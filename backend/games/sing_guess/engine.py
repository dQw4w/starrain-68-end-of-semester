"""你唱我猜 game engine.

Round lifecycle (eos_sg_rounds.status):

    ready ──start──▶ open ──first buzz + window──▶ judging
                      ▲                               │
                      └──────── wrong (not all out) ──┤
                                                      ├── correct ──▶ revealed
                     reveal (skip) from any state ────┴── all out ──▶ revealed

Lockout rule ("一隊打錯則直到所有隊伍都打錯之前喪失同一題的答題機會"):
a team may buzz only while its wrong count equals the minimum wrong count of
all teams. Once every team has `max_wrong_cycles` wrongs, the answer is
revealed automatically.

All mutations happen under one asyncio.Lock (single process), so buzz
handling and admin judgements can't interleave.
"""
import asyncio
import re
from pathlib import Path

import asyncpg
from loguru import logger

from config import BUZZ_OPEN_DELAY_MS, BUZZ_WINDOW_MS
from core import scores
from core.buzzer import Buzz, BuzzCollector, normalize_buzz_ts
from core.clock import now_ms
from core.state import broadcast, broadcast_soon, send_patch_soon, set_active_game
from db import get_pool
from games.base import GameModule
from storage import storage

KEY = "sing_guess"

_YT_PATTERNS = [
    re.compile(r"(?:v=|/embed/|/shorts/|/live/|youtu\.be/|/v/)([A-Za-z0-9_-]{11})"),
    re.compile(r"^([A-Za-z0-9_-]{11})$"),
]


def parse_youtube_id(value: str | None) -> str | None:
    if not value:
        return None
    value = value.strip()
    for pat in _YT_PATTERNS:
        m = pat.search(value)
        if m:
            return m.group(1)
    return None


def youtube_thumb(youtube_id: str | None) -> str | None:
    return f"https://i.ytimg.com/vi/{youtube_id}/hqdefault.jpg" if youtube_id else None


def compute_lockout(team_ids: list[int], wrong: dict[int, int], max_cycles: int) -> tuple[set[int], bool]:
    """Returns (locked team ids, exhausted)."""
    if not team_ids:
        return set(), False
    lowest = min(wrong.get(t, 0) for t in team_ids)
    if lowest >= max_cycles:
        return set(team_ids), True
    return {t for t in team_ids if wrong.get(t, 0) > lowest}, False


def points_for(cfg: dict, difficulty: int) -> int:
    if cfg["scoring_mode"] == "flat":
        return int(cfg["flat_points"])
    return int((cfg["difficulty_points"] or {}).get(str(difficulty), 0))


class GameError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


class SingGuessGame(GameModule):
    key = KEY
    title = "你唱我猜"
    schema_path = Path(__file__).parent / "schema.sql"

    def __init__(self) -> None:
        self.lock = asyncio.Lock()
        self.collector = BuzzCollector()
        self.window_task: asyncio.Task | None = None
        # Ranked buzzes of the current judging phase (for the display).
        self.buzz_list: list[dict] = []
        self.buzz_round_id: int | None = None
        self.winner_ts: int | None = None
        # Rules only change through PUT /config (single instance): cache them.
        self._config: dict | None = None

    # ------------------------------------------------------------------ reads
    async def config(self, conn=None) -> dict:
        if self._config is None:
            db = conn or get_pool()
            self._config = dict(await db.fetchrow("SELECT * FROM eos_sg_config WHERE id = 1"))
        return dict(self._config)

    def invalidate_config(self) -> None:
        self._config = None

    async def current_round(self, conn=None) -> asyncpg.Record | None:
        db = conn or get_pool()
        return await db.fetchrow("SELECT * FROM eos_sg_rounds ORDER BY id DESC LIMIT 1")

    @staticmethod
    async def _team_ids(db) -> list[int]:
        return [r["id"] for r in await db.fetch("SELECT id FROM eos_teams ORDER BY sort_order, id")]

    @staticmethod
    async def _wrong_counts(db, round_id: int) -> dict[int, int]:
        rows = await db.fetch(
            "SELECT team_id, count(*)::int AS n FROM eos_sg_attempts WHERE round_id = $1 AND NOT correct GROUP BY team_id",
            round_id,
        )
        return {r["team_id"]: r["n"] for r in rows}

    async def _lock_info(self, db, round_id: int, max_cycles: int):
        if isinstance(db, asyncpg.Pool):
            team_ids, wrong = await asyncio.gather(self._team_ids(db), self._wrong_counts(db, round_id))
        else:  # one connection (inside a transaction) can't run queries concurrently
            team_ids = await self._team_ids(db)
            wrong = await self._wrong_counts(db, round_id)
        locked, exhausted = compute_lockout(team_ids, wrong, max_cycles)
        return wrong, locked, exhausted

    async def _next_singer_team(self, db) -> int | None:
        last_q = "SELECT singer_team_id FROM eos_sg_rounds WHERE singer_team_id IS NOT NULL ORDER BY id DESC LIMIT 1"
        if isinstance(db, asyncpg.Pool):
            team_ids, last = await asyncio.gather(self._team_ids(db), db.fetchval(last_q))
        else:
            team_ids = await self._team_ids(db)
            last = await db.fetchval(last_q)
        if not team_ids:
            return None
        if last not in team_ids:
            return team_ids[0]
        return team_ids[(team_ids.index(last) + 1) % len(team_ids)]

    async def _can_undo(self, db, r) -> bool:
        if r is None or r["status"] not in ("open", "revealed"):
            return False
        if r["status"] == "revealed" and r["reveal_reason"] not in ("correct", "exhausted"):
            return False
        return bool(await db.fetchval("SELECT 1 FROM eos_sg_attempts WHERE round_id = $1 LIMIT 1", r["id"]))

    async def song_payload(self, song: asyncpg.Record | dict | None, with_audio: bool = True) -> dict | None:
        if song is None:
            return None
        s = dict(song)
        return {
            "id": s["id"],
            "title": s["title"],
            "artist": s["artist"],
            "language": s["language"],
            "difficulty": s["difficulty"],
            "youtube_id": s["youtube_id"],
            "video_start_sec": s["video_start_sec"],
            "audio_url": await storage.url(s["audio_path"]) if with_audio else None,
            "has_audio": bool(s["audio_path"]),
            "audio_start_sec": s["audio_start_sec"],
            "cover_url": s["cover_url"] or youtube_thumb(s["youtube_id"]),
            "notes": s["notes"],
        }

    # ------------------------------------------------------------ snapshots
    async def public_state(self) -> dict:
        pool = get_pool()

        async def none():
            return None

        cfg, r, team_ids = await asyncio.gather(
            self.config(),
            pool.fetchrow(
                "SELECT r.*, (SELECT count(*) FROM eos_sg_rounds) AS round_count FROM eos_sg_rounds r ORDER BY r.id DESC LIMIT 1"
            ),
            self._team_ids(pool),
        )
        if r is None:
            return {"round": None, "round_count": 0}
        round_count = r["round_count"]
        song, attempts, singer_name = await asyncio.gather(
            pool.fetchrow("SELECT * FROM eos_sg_songs WHERE id = $1", r["song_id"]) if r["song_id"] else none(),
            pool.fetch(
                "SELECT team_id, player_name, correct FROM eos_sg_attempts WHERE round_id = $1 ORDER BY id", r["id"]
            ),
            pool.fetchval("SELECT name FROM eos_players WHERE id = $1", r["singer_player_id"])
            if r["singer_player_id"] else none(),
        )
        wrong: dict[int, int] = {}
        for a in attempts:
            if not a["correct"]:
                wrong[a["team_id"]] = wrong.get(a["team_id"], 0) + 1
        locked, _ = compute_lockout(team_ids, wrong, cfg["max_wrong_cycles"])
        status = r["status"]
        rnd = {
            "id": r["id"],
            "number": r["number"],
            "status": status,
            "difficulty": song["difficulty"] if song else None,
            "singer_team_id": r["singer_team_id"],
            "singer_player_name": singer_name,
            "opens_at_ms": r["opens_at_ms"],
            "wrong_counts": {str(k): v for k, v in wrong.items()},
            "locked_team_ids": sorted(locked) if status != "revealed" else [],
            "max_wrong_cycles": cfg["max_wrong_cycles"],
            "attempts": [dict(a) for a in attempts],
            "buzz": None,
            "buzz_list": [],
            "result": None,
            "song": None,
        }
        if status == "judging":
            rnd["buzz"] = {
                "player_id": r["buzz_player_id"],
                "player_name": r["buzz_player_name"],
                "team_id": r["buzz_team_id"],
            }
            if self.buzz_round_id == r["id"]:
                rnd["buzz_list"] = self.buzz_list
        if status == "revealed":
            rnd["result"] = {
                "reason": r["reveal_reason"],
                "winner_team_id": r["winner_team_id"],
                "winner_player_name": r["winner_player_name"],
                "points": r["points_awarded"],
                "bonus": r["bonus_awarded"],
            }
            payload = await self.song_payload(song)
            if payload:
                payload["media"] = cfg["reveal_media"] if payload["youtube_id"] else "cover"
            rnd["song"] = payload
        return {"round": rnd, "round_count": round_count}

    async def admin_state(self) -> dict:
        pool = get_pool()

        async def current():
            r = await self.current_round()
            song = None
            if r is not None and r["song_id"]:
                song = await self.song_payload(await pool.fetchrow("SELECT * FROM eos_sg_songs WHERE id = $1", r["song_id"]))
            return r, song, await self._can_undo(pool, r)

        # Admin always needs the round ("public"), even while another game is on screen.
        public, cfg, (r, current_song, can_undo), history, next_singer, song_count = await asyncio.gather(
            self.public_state(),
            self.config(),
            current(),
            pool.fetch(
                """SELECT r.id, r.number, r.status, r.reveal_reason, r.winner_team_id, r.winner_player_name,
                          r.points_awarded, r.bonus_awarded, r.singer_team_id, s.title, s.artist, s.difficulty
                   FROM eos_sg_rounds r LEFT JOIN eos_sg_songs s ON s.id = r.song_id
                   ORDER BY r.id DESC LIMIT 100"""
            ),
            self._next_singer_team(pool),
            pool.fetchval("SELECT count(*) FROM eos_sg_songs"),
        )
        return {
            "public": public,
            "config": cfg,
            "current_song": current_song,
            "next_singer_team_id": next_singer,
            "can_undo": can_undo,
            "song_count": song_count,
            "history": [dict(h) for h in history],
            "buzz_window_ms": BUZZ_WINDOW_MS,
            "open_delay_ms": BUZZ_OPEN_DELAY_MS,
        }

    # ------------------------------------------------------------- buzzing
    async def handle_ws(self, role: str, player: dict | None, msg: dict, arrival_ms: int) -> dict | None:
        if role != "player" or player is None or msg.get("action") != "buzz":
            return None
        round_id = msg.get("round_id")

        def ack(accepted: bool, reason: str, **extra) -> dict:
            return {"type": "buzz_ack", "game": KEY, "round_id": round_id,
                    "accepted": accepted, "reason": reason, **extra}

        async with self.lock:
            pool = get_pool()
            # Everything the checks need, in one concurrent batch: the latest
            # round, the teams, and the wrong answers of the round being buzzed.
            cfg, r, team_ids, wrong = await asyncio.gather(
                self.config(), self.current_round(), self._team_ids(pool),
                self._wrong_counts(pool, round_id) if isinstance(round_id, int) else asyncio.sleep(0, {}),
            )
            if r is None or r["id"] != round_id:
                return ack(False, "closed")
            if r["status"] == "judging":
                if self.winner_ts is not None and self.buzz_round_id == r["id"]:
                    ts = normalize_buzz_ts(msg.get("ts"), arrival_ms, None) or arrival_ms
                    return ack(False, "late", late_by_ms=max(0, ts - self.winner_ts))
                return ack(False, "closed")
            if r["status"] != "open":
                return ack(False, "closed")
            ts = normalize_buzz_ts(msg.get("ts"), arrival_ms, r["opens_at_ms"])
            if ts is None:
                return ack(False, "early")
            locked, _ = compute_lockout(team_ids, wrong, cfg["max_wrong_cycles"])
            if player["team_id"] in locked:
                return ack(False, "locked")
            added, first = self.collector.add(
                Buzz(player["id"], player["name"], player["team_id"], ts, arrival_ms)
            )
            if first:
                self.window_task = asyncio.create_task(self._close_window(r["id"], arrival_ms))
            return ack(True, "pending")

    async def _close_window(self, round_id: int, first_arrival_ms: int) -> None:
        try:
            # The window runs from when the first buzz *arrived*, not from
            # when its checks finished.
            await asyncio.sleep(max(0, first_arrival_ms + BUZZ_WINDOW_MS - now_ms()) / 1000)
            async with self.lock:
                # No need to re-read the round: every status change happens
                # under self.lock and cancels this task (_clear_buzz), so if
                # we got here the round is still open.
                buzzes = self.collector.ranked()
                self.collector.clear()
                if not buzzes:
                    return
                w = buzzes[0]
                self.buzz_list = [
                    {"player_id": b.player_id, "player_name": b.player_name,
                     "team_id": b.team_id, "delta_ms": b.ts_ms - w.ts_ms}
                    for b in buzzes
                ]
                self.buzz_round_id = round_id
                self.winner_ts = w.ts_ms
                buzz = {"player_id": w.player_id, "player_name": w.player_name, "team_id": w.team_id}
                buzz_list = list(self.buzz_list)

                def show_winner(pub: dict) -> bool:
                    rnd = (pub.get("game") or {}).get("round") if pub.get("active_game") == KEY else None
                    if not rnd or rnd["id"] != round_id or rnd["status"] != "open":
                        return False
                    rnd.update(status="judging", buzz=buzz, buzz_list=buzz_list)
                    return True

                # Who buzzed goes out instantly; the database write and the
                # full rebuild follow.
                send_patch_soon(show_winner)
                await get_pool().execute(
                    """UPDATE eos_sg_rounds SET status = 'judging', buzz_player_id = $2,
                       buzz_player_name = $3, buzz_team_id = $4 WHERE id = $1 AND status = 'open'""",
                    round_id, w.player_id, w.player_name, w.team_id,
                )
            await broadcast(invalidate=True)
        except asyncio.CancelledError:
            pass
        except Exception:
            logger.exception("closing buzz window failed")
            await broadcast(invalidate=True)

    def _clear_buzz(self) -> None:
        if self.window_task and not self.window_task.done():
            self.window_task.cancel()
        self.window_task = None
        self.collector.clear()
        self.buzz_list = []
        self.buzz_round_id = None
        self.winner_ts = None

    # --------------------------------------------------------- admin actions
    async def _require_round(self, conn, statuses: tuple[str, ...] | None = None):
        r = await self.current_round(conn)
        if r is None:
            raise GameError(409, "目前沒有題目")
        if statuses and r["status"] not in statuses:
            raise GameError(409, f"目前題目狀態為 {r['status']}，無法執行此操作")
        return r

    async def _validate_singer(self, conn, team_id: int | None, player_id: int | None) -> None:
        if team_id is not None and not await conn.fetchval("SELECT 1 FROM eos_teams WHERE id = $1", team_id):
            raise GameError(404, "找不到隊伍")
        if player_id is not None:
            pteam = await conn.fetchval("SELECT team_id FROM eos_players WHERE id = $1", player_id)
            if pteam is None:
                raise GameError(404, "找不到玩家")
            if team_id is not None and pteam != team_id:
                raise GameError(400, "演唱者不屬於演唱隊伍")

    async def new_round(self, song_id: int, singer_team_id: int | None, singer_player_id: int | None) -> None:
        async with self.lock:
            async with get_pool().acquire() as conn, conn.transaction():
                r = await self.current_round(conn)
                if r is not None and r["status"] != "revealed":
                    raise GameError(409, "目前題目還沒結束，請先公布答案或刪除本題")
                if not await conn.fetchval("SELECT 1 FROM eos_sg_songs WHERE id = $1", song_id):
                    raise GameError(404, "找不到歌曲")
                if singer_team_id is None:
                    singer_team_id = await self._next_singer_team(conn)
                    singer_player_id = None
                await self._validate_singer(conn, singer_team_id, singer_player_id)
                number = await conn.fetchval("SELECT COALESCE(max(number), 0) + 1 FROM eos_sg_rounds")
                await conn.execute(
                    """INSERT INTO eos_sg_rounds (number, song_id, singer_team_id, singer_player_id, status)
                       VALUES ($1, $2, $3, $4, 'ready')""",
                    number, song_id, singer_team_id, singer_player_id,
                )
            self._clear_buzz()
        await set_active_game(KEY)
        await broadcast()

    async def start(self) -> int:
        async with self.lock:
            async with get_pool().acquire() as conn:
                r = await self._require_round(conn, ("ready",))
                opens_at = now_ms() + BUZZ_OPEN_DELAY_MS
                await conn.execute(
                    "UPDATE eos_sg_rounds SET status = 'open', opens_at_ms = $2 WHERE id = $1", r["id"], opens_at
                )
            self._clear_buzz()
            round_id = r["id"]

            def opened(pub: dict) -> bool:
                rnd = (pub.get("game") or {}).get("round") if pub.get("active_game") == KEY else None
                if not rnd or rnd["id"] != round_id or rnd["status"] != "ready":
                    return False
                rnd.update(status="open", opens_at_ms=opens_at)
                return True

            # Phones must learn opens_at well before it passes: send now,
            # don't wait for the full rebuild.
            send_patch_soon(opened)
        broadcast_soon(invalidate=True)
        return opens_at

    async def judge(self, correct: bool) -> dict:
        async with self.lock:
            async with get_pool().acquire() as conn, conn.transaction():
                r = await self._require_round(conn, ("judging",))
                team_id = r["buzz_team_id"]
                if team_id is None:
                    raise GameError(409, "搶答隊伍已不存在")
                await conn.execute(
                    "INSERT INTO eos_sg_attempts (round_id, team_id, player_id, player_name, correct) VALUES ($1,$2,$3,$4,$5)",
                    r["id"], team_id, r["buzz_player_id"], r["buzz_player_name"] or "", correct,
                )
                cfg = await self.config(conn)
                result: dict = {"correct": correct}
                if correct:
                    song = await conn.fetchrow("SELECT title, difficulty FROM eos_sg_songs WHERE id = $1", r["song_id"])
                    difficulty = song["difficulty"] if song else 3
                    base = points_for(cfg, difficulty)
                    bonus = int(cfg["singer_bonus"]) if r["singer_team_id"] == team_id else 0
                    ref = f"round:{r['id']}"
                    note = f"第{r['number']}題" + (f" {song['title']}" if song else "")
                    if base:
                        await scores.award(team_id, KEY, base, "correct", ref, note, conn)
                    if bonus:
                        await scores.award(team_id, KEY, bonus, "singer_bonus", ref, note + " 演唱加分", conn)
                    await conn.execute(
                        """UPDATE eos_sg_rounds SET status = 'revealed', reveal_reason = 'correct',
                           winner_team_id = $2, winner_player_name = $3, points_awarded = $4,
                           bonus_awarded = $5, revealed_at = now() WHERE id = $1""",
                        r["id"], team_id, r["buzz_player_name"], base, bonus,
                    )
                    result.update(points=base, bonus=bonus, revealed=True)
                else:
                    wrong, locked, exhausted = await self._lock_info(conn, r["id"], cfg["max_wrong_cycles"])
                    if exhausted:
                        await conn.execute(
                            """UPDATE eos_sg_rounds SET status = 'revealed', reveal_reason = 'exhausted',
                               revealed_at = now() WHERE id = $1""",
                            r["id"],
                        )
                        result["revealed"] = True
                    else:
                        opens_at = now_ms() + BUZZ_OPEN_DELAY_MS
                        await conn.execute(
                            """UPDATE eos_sg_rounds SET status = 'open', opens_at_ms = $2, buzz_player_id = NULL,
                               buzz_player_name = NULL, buzz_team_id = NULL WHERE id = $1""",
                            r["id"], opens_at,
                        )
                        result.update(revealed=False, opens_at_ms=opens_at)
            self._clear_buzz()
            if not result.get("revealed", True):
                round_id = r["id"]
                attempt = {"team_id": team_id, "player_name": r["buzz_player_name"] or "", "correct": False}

                def reopened(pub: dict) -> bool:
                    rnd = (pub.get("game") or {}).get("round") if pub.get("active_game") == KEY else None
                    if not rnd or rnd["id"] != round_id or rnd["status"] != "judging":
                        return False
                    rnd.update(
                        status="open", opens_at_ms=opens_at, buzz=None, buzz_list=[],
                        wrong_counts={str(k): v for k, v in wrong.items()},
                        locked_team_ids=sorted(locked), attempts=[*rnd["attempts"], attempt],
                    )
                    return True

                send_patch_soon(reopened)  # same reason as start()
        broadcast_soon(invalidate=True)
        return result

    async def undo(self) -> None:
        """Revert the most recent 答對/答錯 of the current round back to judging."""
        async with self.lock:
            async with get_pool().acquire() as conn, conn.transaction():
                r = await self.current_round(conn)
                if not await self._can_undo(conn, r):
                    raise GameError(409, "沒有可以撤銷的判定")
                last = await conn.fetchrow(
                    "SELECT * FROM eos_sg_attempts WHERE round_id = $1 ORDER BY id DESC LIMIT 1", r["id"]
                )
                await conn.execute("DELETE FROM eos_sg_attempts WHERE id = $1", last["id"])
                await scores.retract(KEY, f"round:{r['id']}", conn)
                await conn.execute(
                    """UPDATE eos_sg_rounds SET status = 'judging', buzz_player_id = $2, buzz_player_name = $3,
                       buzz_team_id = $4, winner_team_id = NULL, winner_player_name = NULL,
                       points_awarded = 0, bonus_awarded = 0, reveal_reason = NULL, revealed_at = NULL
                       WHERE id = $1""",
                    r["id"], last["player_id"], last["player_name"], last["team_id"],
                )
            self._clear_buzz()
            self.buzz_list = [{"player_id": last["player_id"], "player_name": last["player_name"],
                               "team_id": last["team_id"], "delta_ms": 0}]
            self.buzz_round_id = r["id"]
        await broadcast()

    async def reveal(self) -> None:
        async with self.lock:
            async with get_pool().acquire() as conn:
                r = await self._require_round(conn, ("ready", "open", "judging"))
                await conn.execute(
                    """UPDATE eos_sg_rounds SET status = 'revealed', reveal_reason = 'skipped',
                       revealed_at = now() WHERE id = $1""",
                    r["id"],
                )
            self._clear_buzz()
        await broadcast()

    async def delete_round(self) -> None:
        async with self.lock:
            async with get_pool().acquire() as conn, conn.transaction():
                r = await self._require_round(conn)
                await scores.retract(KEY, f"round:{r['id']}", conn)
                await conn.execute("DELETE FROM eos_sg_rounds WHERE id = $1", r["id"])
            self._clear_buzz()
        await broadcast()

    async def set_singer(self, team_id: int | None, player_id: int | None) -> None:
        async with self.lock:
            async with get_pool().acquire() as conn:
                r = await self._require_round(conn, ("ready", "open", "judging"))
                await self._validate_singer(conn, team_id, player_id)
                await conn.execute(
                    "UPDATE eos_sg_rounds SET singer_team_id = $2, singer_player_id = $3 WHERE id = $1",
                    r["id"], team_id, player_id,
                )
        await broadcast()

    async def reset(self, conn: asyncpg.Connection) -> None:
        await conn.execute("DELETE FROM eos_sg_rounds")
        self._clear_buzz()


game = SingGuessGame()
