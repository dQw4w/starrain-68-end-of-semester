"""你畫我猜 (draw_guess).

Every team gets the same word at the same time. On each team, everyone except
that question's guesser sees the word on their phone and draws it on a
physical whiteboard, taking turns, one stroke each. The guesser types guesses
on their phone (max_attempts per question).

- A guess that exactly matches the word or an alias (ignoring case, width,
  spaces, punctuation) is correct automatically; anything else is judged by
  the host.
- Score = points for the attempt it took (attempt_points) + a bonus for the
  finishing order among teams that got it (rank_bonus). Order is by when the
  correct guess *reached the server*, not when the host judged it.
- The host can disqualify a team for a question (0 points, out of the
  ranking).
- Scores are recomputed from scratch ("settled") after every change, so
  late judgments, DQs and undos always leave the scoreboard consistent.
- While a guess waits for the host, a team that got it right *after* that
  guess was submitted is "held": its rank (and so its points) could still
  change if the waiting guess turns out right, so its points are neither
  shown nor added to the scoreboard until every such guess is judged. Teams
  that finished before any waiting guess can't be overtaken and keep theirs.
  Everyone but the host sees a held team as still waiting for a verdict
  (status and the correct guess read "pending"), even after the reveal.

The word is never in the public snapshot (projector + every phone) until the
reveal; drawers get it via private_states().
"""
import asyncio
import unicodedata
from pathlib import Path

import asyncpg
from loguru import logger

from core import scores
from core.clock import now_ms
from core.hub import hub
from core.rotation import next_in_rotation
from core.state import broadcast, broadcast_soon, set_active_game
from db import get_pool
from games.base import GameModule

KEY = "draw_guess"
MAX_GUESS_LEN = 40
# A team is done when it guessed right, used up its attempts, or was
# disqualified. "absent" = a team with no players at all (it can't play, so it
# mustn't hold the reveal back forever).
RESOLVED = ("correct", "out", "dq", "absent")


class GameError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def normalize(text: str) -> str:
    """For auto-judging: full/half width, case, spaces and punctuation don't matter."""
    return "".join(ch for ch in unicodedata.normalize("NFKC", text or "").lower() if ch.isalnum())


def evaluate(
    team_ids: list[int], rows: dict[int, dict], guesses: list[dict], cfg: dict,
    empty_teams: frozenset[int] | set[int] = frozenset(),
) -> dict[int, dict]:
    """Pure scoring for one question.

    rows: team_id -> eos_dg_teams row; guesses: in submission order;
    empty_teams: teams without any players.
    Status per team: dq | correct | pending | out | absent (no players) | guessing.
    """
    max_attempts = int(cfg["max_attempts"])
    attempt_points = [int(x) for x in (cfg["attempt_points"] or [])]
    rank_bonus = [int(x) for x in (cfg["rank_bonus"] or [])]
    by_team: dict[int, list[dict]] = {t: [] for t in team_ids}
    for g in guesses:
        by_team.setdefault(g["team_id"], []).append(g)

    out: dict[int, dict] = {}
    finishers: list[int] = []
    for t in team_ids:
        gs = by_team.get(t, [])
        row = rows.get(t)
        dq = bool(row and row["dq"])
        correct_idx = next((i for i, g in enumerate(gs) if g["verdict"] == "correct"), None)
        wrong = sum(1 for g in gs if g["verdict"] == "wrong")
        pending = any(g["verdict"] == "pending" for g in gs)
        if dq:
            status = "dq"
        elif correct_idx is not None:
            status = "correct"
        elif pending:
            status = "pending"
        elif wrong >= max_attempts:
            status = "out"
        elif t in empty_teams and not gs:
            status = "absent"
        else:
            status = "guessing"
        e = {"status": status, "guesses": gs, "wrong": wrong, "pending": pending,
             "attempt_no": None, "correct_ms": None, "rank": None, "points": 0, "bonus": 0, "held": False}
        if status == "correct":
            e["attempt_no"] = correct_idx + 1
            e["correct_ms"] = gs[correct_idx]["submitted_ms"]
            e["points"] = attempt_points[correct_idx] if correct_idx < len(attempt_points) else 0
            finishers.append(t)
        out[t] = e

    finishers.sort(key=lambda t: (out[t]["correct_ms"], t))
    for i, t in enumerate(finishers):
        out[t]["rank"] = i + 1
        out[t]["bonus"] = rank_bonus[i] if i < len(rank_bonus) else 0
    # A guess still waiting for the host could, if right, rank ahead of every
    # team that finished at or after the moment it was submitted.
    waiting = [g["submitted_ms"] for g in guesses
               if g["verdict"] == "pending" and out.get(g["team_id"], {}).get("status") != "dq"]
    if waiting:
        first_waiting = min(waiting)
        for t in finishers:
            out[t]["held"] = out[t]["correct_ms"] >= first_waiting
    return out


next_guesser = next_in_rotation


class DrawGuessGame(GameModule):
    key = KEY
    title = "你畫我猜"
    schema_path = Path(__file__).parent / "schema.sql"

    def __init__(self) -> None:
        self.lock = asyncio.Lock()
        self._config: dict | None = None
        self._timer: asyncio.Task | None = None

    # ------------------------------------------------------------------ reads
    async def config(self, db=None) -> dict:
        if self._config is None:
            self._config = dict(await (db or get_pool()).fetchrow("SELECT * FROM eos_dg_config WHERE id = 1"))
        return dict(self._config)

    def invalidate_config(self) -> None:
        self._config = None

    async def current_question(self, db=None) -> asyncpg.Record | None:
        return await (db or get_pool()).fetchrow("SELECT * FROM eos_dg_questions ORDER BY id DESC LIMIT 1")

    async def _load(self, db, qid: int):
        """(teams, rows by team, guesses) for one question."""
        queries = (
            ("fetch", "SELECT t.id, t.name, (SELECT count(*) FROM eos_players p WHERE p.team_id = t.id)::int AS players "
                      "FROM eos_teams t ORDER BY t.sort_order, t.id", ()),
            ("fetch", "SELECT * FROM eos_dg_teams WHERE question_id = $1", (qid,)),
            ("fetch", "SELECT * FROM eos_dg_guesses WHERE question_id = $1 ORDER BY id", (qid,)),
        )
        if isinstance(db, asyncpg.Pool):
            teams, rows, guesses = await asyncio.gather(*(db.fetch(sql, *a) for _, sql, a in queries))
        else:  # one connection can't run queries concurrently
            teams, rows, guesses = [await db.fetch(sql, *a) for _, sql, a in queries]
        return [dict(t) for t in teams], {r["team_id"]: dict(r) for r in rows}, [dict(g) for g in guesses]

    async def _evaluate(self, db, q) -> tuple[dict, list[dict], dict, dict]:
        cfg = await self.config(db)
        teams, rows, guesses = await self._load(db, q["id"])
        empty = {t["id"] for t in teams if not t["players"]}
        return cfg, teams, rows, evaluate([t["id"] for t in teams], rows, guesses, cfg, empty)

    def _payload(self, q, cfg: dict, teams: list[dict], rows: dict, ev: dict, full: bool) -> dict:
        """The question as the projector/phones (full=False) or host (full=True) see it."""
        revealed = q["status"] == "revealed"
        show_text = full or revealed
        started = q["started_at_ms"]
        team_list = []
        for t in teams:
            e, row = ev[t["id"]], rows.get(t["id"])
            # Held: shown to everyone but the host as still waiting.
            masked = e["held"] and not full
            attempts = []
            for g in e["guesses"]:
                a = {"verdict": "pending" if masked and g["verdict"] == "correct" else g["verdict"], "auto": g["auto"], "by_host": g["by_host"],
                     "after_ms": g["submitted_ms"] - started if started else None}
                if show_text:
                    a.update(id=g["id"], text=g["text"], player_name=g["player_name"])
                attempts.append(a)
            team_list.append({
                "team_id": t["id"],
                "guesser_player_id": row["guesser_player_id"] if row else None,
                "guesser_name": row["guesser_name"] if row else None,
                "dq": bool(row and row["dq"]),
                "status": "pending" if masked else e["status"],
                "attempts": attempts,
                "attempt_no": None if masked else e["attempt_no"],
                "correct_after_ms": None if masked else (e["correct_ms"] - started if e["correct_ms"] and started else None),
                # Held (see module doc): the host sees the provisional numbers,
                # everyone else only that the team got it.
                "held": e["held"],
                "rank": None if e["held"] and not full else e["rank"],
                "points": 0 if e["held"] and not full else e["points"],
                "bonus": 0 if e["held"] and not full else e["bonus"],
            })
        return {
            "id": q["id"],
            "number": q["number"],
            "status": q["status"],
            "started_at_ms": q["started_at_ms"],
            "ends_at_ms": q["ends_at_ms"],
            "max_attempts": cfg["max_attempts"],
            "word": q["word"] if show_text else None,
            # 分類提示 (config category_hint): public once the question starts.
            "category": (q["category"] or None)
            if full or (cfg["category_hint"] and q["status"] != "ready") else None,
            "aliases": list(q["aliases"]) if full else None,
            "teams": team_list,
        }

    # ------------------------------------------------------------ snapshots
    async def public_state(self) -> dict:
        pool = get_pool()
        q = await pool.fetchrow(
            "SELECT q.*, (SELECT count(*) FROM eos_dg_questions) AS question_count "
            "FROM eos_dg_questions q ORDER BY q.id DESC LIMIT 1"
        )
        if q is None:
            return {"question": None, "question_count": 0}
        cfg, teams, rows, ev = await self._evaluate(pool, q)
        return {"question": self._payload(q, cfg, teams, rows, ev, full=False), "question_count": q["question_count"]}

    async def admin_state(self) -> dict:
        pool = get_pool()

        async def current():
            q = await self.current_question(pool)
            if q is None:
                return None
            cfg, teams, rows, ev = await self._evaluate(pool, q)
            return self._payload(q, cfg, teams, rows, ev, full=True)

        question, cfg, history, points, word_count = await asyncio.gather(
            current(),
            self.config(),
            pool.fetch("SELECT id, number, word, status FROM eos_dg_questions ORDER BY id DESC LIMIT 100"),
            pool.fetch(
                "SELECT ref, team_id, sum(points)::int AS pts FROM eos_score_events "
                "WHERE game_key = $1 GROUP BY ref, team_id",
                KEY,
            ),
            pool.fetchval("SELECT count(*) FROM eos_dg_words"),
        )
        by_ref: dict[str, dict[str, int]] = {}
        for p in points:
            by_ref.setdefault(p["ref"], {})[str(p["team_id"])] = p["pts"]
        return {
            "question": question,
            "config": cfg,
            "word_count": word_count,
            "history": [{**dict(h), "points": by_ref.get(f"q:{h['id']}", {})} for h in history],
        }

    async def private_states(self, player_ids: set[int]) -> dict[int, dict]:
        """Drawers see the word once the question starts; the guesser never
        does (until the reveal). Each team sees its own guesses."""
        pool = get_pool()
        q, players = await asyncio.gather(
            self.current_question(pool),
            pool.fetch("SELECT id, team_id FROM eos_players WHERE id = ANY($1::int[])", list(player_ids)),
        )
        if q is None:
            return {p["id"]: {"question_id": None} for p in players}
        _, _, rows, ev = await self._evaluate(pool, q)
        # A held team sees its correct guess as still waiting (see _payload).
        out = {}
        for p in players:
            row = rows.get(p["team_id"])
            role = "guesser" if row and row["guesser_player_id"] == p["id"] else "drawer"
            sees_word = q["status"] == "revealed" or (q["status"] == "active" and role == "drawer")
            out[p["id"]] = {
                "question_id": q["id"],
                "role": role,
                "word": q["word"] if sees_word else None,
                "team_guesses": [
                    {"text": g["text"], "by_host": g["by_host"],
                     "verdict": "pending" if e["held"] and g["verdict"] == "correct" else g["verdict"]}
                    for e in [ev.get(p["team_id"])] if e for g in e["guesses"]
                ],
            }
        return out

    # ------------------------------------------------------- scoring helpers
    async def _settle(self, conn, q) -> tuple[dict, dict]:
        """Recompute this question's points from scratch and replace its score events."""
        cfg, teams, rows, ev = await self._evaluate(conn, q)
        ref = f"q:{q['id']}"
        await scores.retract(KEY, ref, conn)
        note = f"第{q['number']}題 {q['word']}"
        for t in teams:
            e = ev[t["id"]]
            if e["held"]:  # released once the waiting guesses are judged
                continue
            if e["points"]:
                await scores.award(t["id"], KEY, e["points"], "correct", ref, f"{note}（第{e['attempt_no']}次猜中）", conn)
            if e["bonus"]:
                await scores.award(t["id"], KEY, e["bonus"], "speed_bonus", ref, f"{note} 第{e['rank']}名", conn)
        return cfg, ev

    async def _maybe_auto_reveal(self, conn, q, cfg: dict, ev: dict) -> bool:
        """Reveal only once every team is done: guessed right, used up its
        attempts, or was disqualified. (A time limit running out only closes
        guessing; the host reveals.)"""
        if not cfg["auto_reveal"] or q["status"] != "active":
            return False
        if not all(e["status"] in RESOLVED for e in ev.values()):
            return False
        await conn.execute(
            "UPDATE eos_dg_questions SET status = 'revealed', revealed_at = now() WHERE id = $1", q["id"]
        )
        self._cancel_timer()
        return True

    async def _require_question(self, conn, statuses: tuple[str, ...] | None = None):
        q = await self.current_question(conn)
        if q is None:
            raise GameError(409, "目前沒有題目")
        if statuses and q["status"] not in statuses:
            raise GameError(409, "這一題目前的狀態不能這樣操作")
        return q

    # ---------------------------------------------------------------- timer
    def _cancel_timer(self) -> None:
        if self._timer and not self._timer.done():
            self._timer.cancel()
        self._timer = None

    def _schedule_timer(self, qid: int, ends_at_ms: int) -> None:
        self._cancel_timer()
        self._timer = asyncio.create_task(self._on_timeout(qid, ends_at_ms))

    async def _on_timeout(self, qid: int, ends_at_ms: int) -> None:
        try:
            await asyncio.sleep(max(0, ends_at_ms - now_ms()) / 1000 + 0.05)
            # Guessing closes (guesses after ends_at are rejected); the answer
            # stays hidden until the host reveals it.
            await broadcast()
        except asyncio.CancelledError:
            pass
        except Exception:
            logger.exception("draw_guess timeout handling failed")

    async def startup(self) -> None:
        q = await self.current_question()
        if q is not None and q["status"] == "active" and q["ends_at_ms"]:
            self._schedule_timer(q["id"], q["ends_at_ms"])

    # --------------------------------------------------------------- phones
    async def handle_ws(self, role: str, player: dict | None, msg: dict, arrival_ms: int) -> dict | None:
        if role != "player" or player is None or msg.get("action") != "guess":
            return None
        qid = msg.get("question_id")

        def ack(accepted: bool, reason: str) -> dict:
            return {"type": "guess_ack", "game": KEY, "question_id": qid, "accepted": accepted, "reason": reason}

        text = " ".join(str(msg.get("text") or "").split())[:MAX_GUESS_LEN]
        if not text:
            return ack(False, "empty")
        async with self.lock:
            async with get_pool().acquire() as conn, conn.transaction():
                q = await self.current_question(conn)
                if q is None or q["id"] != qid:
                    return ack(False, "closed")
                if q["status"] == "ready":
                    return ack(False, "not_started")
                if q["status"] != "active":
                    return ack(False, "closed")
                if q["ends_at_ms"] is not None and arrival_ms > q["ends_at_ms"]:
                    return ack(False, "time_up")
                cfg, _, rows, ev = await self._evaluate(conn, q)
                row = rows.get(player["team_id"])
                if not row or row["guesser_player_id"] != player["id"]:
                    return ack(False, "not_guesser")
                status = ev[player["team_id"]]["status"]
                if status in ("dq", "correct", "out", "pending"):
                    return ack(False, status)
                answers = {normalize(w) for w in [q["word"], *q["aliases"]]} - {""}
                correct = bool(cfg["auto_exact"]) and normalize(text) in answers
                await conn.execute(
                    """INSERT INTO eos_dg_guesses (question_id, team_id, player_id, player_name, text, submitted_ms, verdict, auto)
                       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)""",
                    q["id"], player["team_id"], player["id"], player["name"], text, arrival_ms,
                    "correct" if correct else "pending", correct,
                )
                cfg, ev = await self._settle(conn, q)
                await self._maybe_auto_reveal(conn, q, cfg, ev)
        broadcast_soon()
        return ack(True, "correct" if correct else "pending")

    # --------------------------------------------------------- host actions
    async def new_question(self, word_id: int | None, word: str | None, aliases: list[str]) -> int:
        async with self.lock:
            async with get_pool().acquire() as conn, conn.transaction():
                q = await self.current_question(conn)
                if q is not None and q["status"] != "revealed":
                    raise GameError(409, "上一題還沒結束（先公布答案或刪除）")
                category = ""
                if word_id is not None:
                    w = await conn.fetchrow("SELECT word, aliases, category FROM eos_dg_words WHERE id = $1", word_id)
                    if w is None:
                        raise GameError(404, "找不到這個詞")
                    word, aliases, category = w["word"], list(w["aliases"]), w["category"]
                word = (word or "").strip()
                if not word:
                    raise GameError(400, "請輸入題目")
                number = await conn.fetchval("SELECT COALESCE(max(number), 0) + 1 FROM eos_dg_questions")
                qid = await conn.fetchval(
                    "INSERT INTO eos_dg_questions (number, word_id, word, aliases, category) "
                    "VALUES ($1, $2, $3, $4, $5) RETURNING id",
                    number, word_id, word, clean_aliases(word, aliases), category,
                )
                teams = await conn.fetch("SELECT id FROM eos_teams ORDER BY sort_order, id")
                players = await conn.fetch("SELECT id, name, team_id FROM eos_players ORDER BY created_at, id")
                last = {
                    r["team_id"]: r["guesser_player_id"]
                    for r in await conn.fetch(
                        """SELECT DISTINCT ON (t.team_id) t.team_id, t.guesser_player_id
                           FROM eos_dg_teams t JOIN eos_dg_questions q ON q.id = t.question_id
                           WHERE t.guesser_player_id IS NOT NULL AND q.id <> $1
                           ORDER BY t.team_id, q.id DESC""",
                        qid,
                    )
                }
                online = hub.online_player_ids()
                for t in teams:
                    members = [dict(p) for p in players if p["team_id"] == t["id"]]
                    g = next_guesser(members, last.get(t["id"]), online)
                    await conn.execute(
                        "INSERT INTO eos_dg_teams (question_id, team_id, guesser_player_id, guesser_name) VALUES ($1, $2, $3, $4)",
                        qid, t["id"], g["id"] if g else None, g["name"] if g else None,
                    )
            self._cancel_timer()
        await set_active_game(KEY)
        await broadcast()
        return qid

    async def start(self) -> dict:
        async with self.lock:
            async with get_pool().acquire() as conn:
                q = await self._require_question(conn, ("ready",))
                cfg = await self.config(conn)
                started = now_ms()
                ends = started + int(cfg["time_limit_sec"]) * 1000 if cfg["time_limit_sec"] else None
                await conn.execute(
                    "UPDATE eos_dg_questions SET status = 'active', started_at_ms = $2, ends_at_ms = $3 WHERE id = $1",
                    q["id"], started, ends,
                )
            if ends:
                self._schedule_timer(q["id"], ends)
        await broadcast()
        return {"started_at_ms": started, "ends_at_ms": ends}

    async def set_guesser(self, team_id: int, player_id: int | None) -> None:
        async with self.lock:
            async with get_pool().acquire() as conn, conn.transaction():
                q = await self._require_question(conn, ("ready", "active"))
                name = None
                if player_id is not None:
                    p = await conn.fetchrow("SELECT name, team_id FROM eos_players WHERE id = $1", player_id)
                    if p is None or p["team_id"] != team_id:
                        raise GameError(400, "這位玩家不在這一隊")
                    name = p["name"]
                await conn.execute(
                    """INSERT INTO eos_dg_teams (question_id, team_id, guesser_player_id, guesser_name) VALUES ($1, $2, $3, $4)
                       ON CONFLICT (question_id, team_id) DO UPDATE SET guesser_player_id = $3, guesser_name = $4""",
                    q["id"], team_id, player_id, name,
                )
        await broadcast()

    async def judge(self, guess_id: int, correct: bool) -> None:
        async with self.lock:
            async with get_pool().acquire() as conn, conn.transaction():
                g = await conn.fetchrow("SELECT * FROM eos_dg_guesses WHERE id = $1", guess_id)
                if g is None:
                    raise GameError(404, "找不到這個猜測")
                if g["verdict"] != "pending":
                    raise GameError(409, "這個猜測已經判定過了")
                await conn.execute(
                    "UPDATE eos_dg_guesses SET verdict = $2 WHERE id = $1", guess_id, "correct" if correct else "wrong"
                )
                q = await conn.fetchrow("SELECT * FROM eos_dg_questions WHERE id = $1", g["question_id"])
                cfg, ev = await self._settle(conn, q)
                await self._maybe_auto_reveal(conn, q, cfg, ev)
        await broadcast()

    async def undo_last(self, team_id: int) -> None:
        """Take back the team's latest verdict (back to 'waiting for the
        host'), or withdraw a guess that hasn't been judged yet."""
        async with self.lock:
            async with get_pool().acquire() as conn, conn.transaction():
                q = await self._require_question(conn)
                g = await conn.fetchrow(
                    "SELECT * FROM eos_dg_guesses WHERE question_id = $1 AND team_id = $2 ORDER BY id DESC LIMIT 1",
                    q["id"], team_id,
                )
                if g is None:
                    raise GameError(409, "這隊還沒有猜測")
                if g["verdict"] == "pending" or g["by_host"]:
                    await conn.execute("DELETE FROM eos_dg_guesses WHERE id = $1", g["id"])
                else:
                    await conn.execute("UPDATE eos_dg_guesses SET verdict = 'pending', auto = FALSE WHERE id = $1", g["id"])
                await self._settle(conn, q)
        await broadcast()

    async def set_dq(self, team_id: int, dq: bool) -> None:
        async with self.lock:
            async with get_pool().acquire() as conn, conn.transaction():
                q = await self._require_question(conn)
                await conn.execute(
                    """INSERT INTO eos_dg_teams (question_id, team_id, dq) VALUES ($1, $2, $3)
                       ON CONFLICT (question_id, team_id) DO UPDATE SET dq = $3""",
                    q["id"], team_id, dq,
                )
                cfg, ev = await self._settle(conn, q)
                await self._maybe_auto_reveal(conn, q, cfg, ev)
        await broadcast()

    async def host_correct(self, team_id: int) -> None:
        """The host heard the right answer (e.g. said out loud): counts as a
        correct attempt at this moment."""
        async with self.lock:
            async with get_pool().acquire() as conn, conn.transaction():
                q = await self._require_question(conn, ("active", "revealed"))
                _, _, rows, ev = await self._evaluate(conn, q)
                e = ev.get(team_id)
                if e is None:
                    raise GameError(404, "找不到隊伍")
                if e["pending"]:
                    raise GameError(409, "這隊有猜測還沒判定，請先判定")
                if e["status"] == "correct":
                    raise GameError(409, "這隊已經答對了")
                row = rows.get(team_id)
                await conn.execute(
                    """INSERT INTO eos_dg_guesses (question_id, team_id, player_id, player_name, text, submitted_ms, verdict, by_host)
                       VALUES ($1, $2, $3, $4, '（主持人判定答對）', $5, 'correct', TRUE)""",
                    q["id"], team_id, row["guesser_player_id"] if row else None,
                    (row["guesser_name"] if row else None) or "", now_ms(),
                )
                cfg, ev = await self._settle(conn, q)
                await self._maybe_auto_reveal(conn, q, cfg, ev)
        await broadcast()

    async def reveal(self) -> None:
        async with self.lock:
            async with get_pool().acquire() as conn, conn.transaction():
                q = await self._require_question(conn, ("ready", "active"))
                await conn.execute(
                    "UPDATE eos_dg_questions SET status = 'revealed', revealed_at = now() WHERE id = $1", q["id"]
                )
                await self._settle(conn, q)
            self._cancel_timer()
        await broadcast()

    async def delete_question(self) -> None:
        async with self.lock:
            async with get_pool().acquire() as conn, conn.transaction():
                q = await self._require_question(conn)
                await scores.retract(KEY, f"q:{q['id']}", conn)
                await conn.execute("DELETE FROM eos_dg_questions WHERE id = $1", q["id"])
            self._cancel_timer()
        await broadcast()

    async def reset(self, conn: asyncpg.Connection) -> None:
        await conn.execute("DELETE FROM eos_dg_questions")
        self._cancel_timer()


def clean_aliases(word: str, aliases: list[str]) -> list[str]:
    seen = {normalize(word)}
    out = []
    for a in aliases or []:
        a = " ".join(str(a).split())
        n = normalize(a)
        if n and n not in seen:
            seen.add(n)
            out.append(a)
    return out


game = DrawGuessGame()
