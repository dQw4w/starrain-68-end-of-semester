"""你唱我猜 game engine.

Round lifecycle (eos_sg_rounds.status):

    ready ──start──▶ open ──first buzz + window──▶ judging
                      ▲                               │
                      └──────── wrong (not all out) ──┤
                                                      ├── correct ──▶ revealed
                     reveal (skip) from any state ────┴── all out ──▶ revealed
                     singer cheated (any state) ─────────────────────▶ revealed ('cheat', no points)

Scoring: the team that answers right gets the question's points, and the
singer's team gets `singer_bonus` (smaller than any question's points) as
long as *some* team got it right.

Wrong answers: the team can't buzz again until `wrong_cooldown_sec` more of
the *song* has played — measured on the song clock, which runs only while
buzzing is open and is frozen while a buzz is being judged. Everyone else can
buzz as soon as buzzing reopens. After
`max_attempts` wrong answers a team is out for the question. Once every team
(with players) is out, the answer is revealed automatically.

All mutations happen under one asyncio.Lock (single process), so buzz
handling and admin judgements can't interleave. Because of that, the data
buzzes and verdicts work from (current round, its attempts, the song, the
teams) can be cached in memory: every mutation drops the cache when it
releases the lock and a background task reloads it right away. With a remote
database (~150 ms per query) this is what keeps a burst of 30 buzzes and the
host's 開始 / 答對 / 答錯 fast: the outcome is decided from memory, sent to
every screen at once, and only then written.
"""
import asyncio
import contextlib
import re
from pathlib import Path

import asyncpg
from loguru import logger

import auth
from config import BUZZ_OPEN_DELAY_MS, BUZZ_WINDOW_MS
from core import scores
from core.buzzer import Buzz, BuzzCollector, normalize_buzz_ts
from core.clock import now_ms
from core.hub import hub
from core.rotation import next_in_rotation
from core.state import broadcast, broadcast_soon, send_patch_soon, set_active_game
from db import get_pool
from games.base import GameModule
from games.sing_guess.audiofix import repair_existing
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


def song_time(r, now: int) -> int:
    """Song-clock ms at server time `now`: runs while buzzing is open, frozen
    while a buzz is being judged."""
    base = r["song_ms"] or 0
    started = r["clock_started_ms"]
    return base + max(0, now - started) if r["status"] == "open" and started else base


def compute_lockout(
    team_ids: list[int], attempts: list, max_attempts: int, cooldown_sec: int, song_now: int,
) -> tuple[dict[int, int], set[int], dict[int, int], bool]:
    """From a round's attempts: (wrong counts, teams out of attempts,
    {team: song-clock ms when its cooldown ends} for teams still cooling down,
    everyone out?)."""
    wrong: dict[int, int] = {}
    last_wrong: dict[int, int] = {}
    for a in attempts:
        if not a["correct"]:
            t = a["team_id"]
            wrong[t] = wrong.get(t, 0) + 1
            last_wrong[t] = max(last_wrong.get(t, -1), a["song_ms"] if a["song_ms"] is not None else -1)
    out = {t for t, n in wrong.items() if n >= max_attempts}
    cooldown = {
        t: at + cooldown_sec * 1000
        for t, at in last_wrong.items()
        if t not in out and at >= 0 and at + cooldown_sec * 1000 > song_now
    }
    exhausted = bool(team_ids) and all(t in out for t in team_ids)
    return wrong, out, cooldown, exhausted


def points_for(cfg: dict, difficulty: int) -> int:
    if cfg["scoring_mode"] == "flat":
        return int(cfg["flat_points"])
    return int((cfg["difficulty_points"] or {}).get(str(difficulty), 0))


_UNSET = object()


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
        # Cache (see module doc): latest round row, (round id, its attempts),
        # songs by id, and (players_version, team ids with players).
        self._round_cache: object = _UNSET
        # Deleting a player/team nulls ids in the round row (FK SET NULL):
        # reload the row when players/teams changed.
        self._round_version = -1
        self._attempts_cache: tuple[int, list] | None = None
        self._songs: dict[int, asyncpg.Record | None] = {}
        self._team_ids_cache: tuple[int, list[int]] | None = None
        self._warm_tasks: set[asyncio.Task] = set()

    def _dirty(self) -> None:
        self._round_cache = _UNSET
        self._attempts_cache = None

    async def startup(self) -> None:
        # Background: fix YouTube's fragmented m4a files (see audiofix.py).
        t = asyncio.get_running_loop().create_task(repair_existing(self))
        self._warm_tasks.add(t)
        t.add_done_callback(self._warm_tasks.discard)

    def invalidate_songs(self) -> None:
        self._songs.clear()

    def _warm_soon(self) -> None:
        try:
            t = asyncio.get_running_loop().create_task(self._warm())
        except RuntimeError:
            return
        self._warm_tasks.add(t)
        t.add_done_callback(self._warm_tasks.discard)

    async def _warm(self) -> None:
        """Reload the cache in the background after a change, so the next
        buzz or verdict finds it ready."""
        try:
            async with self.lock:
                r = await self._cached_round()
                if r is not None:
                    await asyncio.gather(self._cached_attempts(r["id"]), self._song(r["song_id"]), self._cached_team_ids())
        except Exception:
            logger.exception("sing_guess cache warm-up failed")

    def _round_stale(self) -> bool:
        return self._round_cache is _UNSET or self._round_version != auth.players_version

    async def _cached_round(self):
        if self._round_stale():
            version = auth.players_version
            self._round_cache = await self.current_round()
            self._round_version = version
        return self._round_cache

    async def _cached_attempts(self, round_id: int) -> list:
        if self._attempts_cache is None or self._attempts_cache[0] != round_id:
            self._attempts_cache = (round_id, list(await self._attempts(get_pool(), round_id)))
        return self._attempts_cache[1]

    async def _song(self, song_id: int | None):
        if song_id is None:
            return None
        if song_id not in self._songs:
            self._songs[song_id] = await get_pool().fetchrow("SELECT * FROM eos_sg_songs WHERE id = $1", song_id)
        return self._songs[song_id]

    async def _cached_team_ids(self) -> list[int]:
        version = auth.players_version  # bumped on every player/team change
        if self._team_ids_cache is None or self._team_ids_cache[0] != version:
            self._team_ids_cache = (version, await self._team_ids(get_pool()))
        return self._team_ids_cache[1]

    @contextlib.asynccontextmanager
    async def _writing(self):
        """The lock, for anything that may change rounds or attempts: the
        buzz-check cache is dropped on the way out (also on errors)."""
        async with self.lock:
            try:
                yield
            finally:
                self._dirty()
                self._warm_soon()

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
        # Only teams with players take part (an empty team can't buzz, so it
        # mustn't hold back "everyone is out", nor be sent on stage).
        return [r["id"] for r in await db.fetch(
            "SELECT t.id FROM eos_teams t WHERE EXISTS (SELECT 1 FROM eos_players p WHERE p.team_id = t.id) "
            "ORDER BY t.sort_order, t.id"
        )]

    @staticmethod
    async def _attempts(db, round_id: int):
        return await db.fetch(
            "SELECT team_id, player_name, correct, at_ms, song_ms FROM eos_sg_attempts WHERE round_id = $1 ORDER BY id", round_id
        )

    async def _lock_info(self, db, round_id: int, cfg: dict, song_now: int):
        if isinstance(db, asyncpg.Pool):
            team_ids, attempts = await asyncio.gather(self._team_ids(db), self._attempts(db, round_id))
        else:  # one connection (inside a transaction) can't run queries concurrently
            team_ids = await self._team_ids(db)
            attempts = await self._attempts(db, round_id)
        return compute_lockout(team_ids, attempts, cfg["max_attempts"], cfg["wrong_cooldown_sec"], song_now)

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

    async def _next_singers(self, db) -> dict[int, dict]:
        """Per team: who sings next if the host doesn't choose (rotation
        through the team in join order, preferring connected phones)."""
        players = await db.fetch("SELECT id, name, team_id FROM eos_players ORDER BY created_at, id")
        last = {
            r["singer_team_id"]: r["singer_player_id"]
            for r in await db.fetch(
                """SELECT DISTINCT ON (singer_team_id) singer_team_id, singer_player_id FROM eos_sg_rounds
                   WHERE singer_team_id IS NOT NULL AND singer_player_id IS NOT NULL
                   ORDER BY singer_team_id, id DESC"""
            )
        }
        online = hub.online_player_ids()
        by_team: dict[int, list[dict]] = {}
        for p in players:
            by_team.setdefault(p["team_id"], []).append({"id": p["id"], "name": p["name"]})
        out = {}
        for team_id, members in by_team.items():
            pick = next_in_rotation(members, last.get(team_id), online)
            if pick:
                out[team_id] = pick
        return out

    async def _next_singer_excluding(self, conn, team_id: int, round_id: int) -> dict | None:
        members = [dict(m) for m in await conn.fetch(
            "SELECT id, name FROM eos_players WHERE team_id = $1 ORDER BY created_at, id", team_id
        )]
        last = await conn.fetchval(
            """SELECT singer_player_id FROM eos_sg_rounds WHERE singer_team_id = $1 AND singer_player_id IS NOT NULL
               AND id <> $2 ORDER BY id DESC LIMIT 1""",
            team_id, round_id,
        )
        return next_in_rotation(members, last, hub.online_player_ids())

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
            "reveal_start_sec": s.get("reveal_start_sec"),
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
            self._attempts(pool, r["id"]),
            pool.fetchval("SELECT name FROM eos_players WHERE id = $1", r["singer_player_id"])
            if r["singer_player_id"] else none(),
        )
        wrong, out, cooldown, _ = compute_lockout(
            team_ids, attempts, cfg["max_attempts"], cfg["wrong_cooldown_sec"], song_time(r, now_ms())
        )
        status = r["status"]
        rnd = {
            "id": r["id"],
            "number": r["number"],
            "status": status,
            "difficulty": song["difficulty"] if song else None,
            # 語言提示 (config language_hint), once the song plays. Not while
            # 'ready': teams would pick their singer by language.
            "language": (song["language"] or None)
            if song and cfg["language_hint"] and status != "ready" else None,
            "singer_team_id": r["singer_team_id"],
            "singer_player_id": r["singer_player_id"],
            "singer_mode": cfg["singer_mode"],
            "singer_player_name": singer_name,
            "opens_at_ms": r["opens_at_ms"],
            "wrong_counts": {str(k): v for k, v in wrong.items()},
            # Out of attempts for this question:
            "locked_team_ids": sorted(out) if status != "revealed" else [],
            # Team id -> song-clock ms when it may buzz again; phones run the
            # song clock from song_clock (frozen while started_ms is null).
            "cooldown_until_song": {str(k): v for k, v in cooldown.items()} if status != "revealed" else {},
            "song_clock": {
                "base_ms": r["song_ms"],
                "started_ms": r["clock_started_ms"] if status == "open" else None,
            },
            "max_attempts": cfg["max_attempts"],
            "cooldown_sec": cfg["wrong_cooldown_sec"],
            "attempts": [{k: a[k] for k in ("team_id", "player_name", "correct")} for a in attempts],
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
        public, cfg, (r, current_song, can_undo), history, next_singer, song_count, next_singers = await asyncio.gather(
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
            self._next_singers(pool),
        )
        return {
            "public": public,
            "config": cfg,
            "current_song": current_song,
            "next_singer_team_id": next_singer,
            "next_singers": {str(k): v for k, v in next_singers.items()},
            "can_undo": can_undo,
            "song_count": song_count,
            "history": [dict(h) for h in history],
            "buzz_window_ms": BUZZ_WINDOW_MS,
            "open_delay_ms": BUZZ_OPEN_DELAY_MS,
        }

    # ------------------------------------------------------------- buzzing
    async def handle_ws(self, role: str, player: dict | None, msg: dict, arrival_ms: int) -> dict | None:
        if role != "player" or player is None:
            return None
        if msg.get("action") in ("claim_singer", "release_singer"):
            return await self._claim_singer(player, msg.get("round_id"), msg["action"] == "claim_singer")
        if msg.get("action") != "buzz":
            return None
        round_id = msg.get("round_id")

        def ack(accepted: bool, reason: str, **extra) -> dict:
            return {"type": "buzz_ack", "game": KEY, "round_id": round_id,
                    "accepted": accepted, "reason": reason, **extra}

        async with self.lock:
            if self._round_stale() or (
                isinstance(round_id, int) and (self._attempts_cache is None or self._attempts_cache[0] != round_id)
            ):
                # Cold cache (first buzz since the last change): one concurrent batch.
                pool = get_pool()
                self._round_version = auth.players_version
                _, r, attempts = await asyncio.gather(
                    self.config(), self.current_round(),
                    self._attempts(pool, round_id) if isinstance(round_id, int) else asyncio.sleep(0, []),
                )
                self._round_cache = r
                if isinstance(round_id, int):
                    self._attempts_cache = (round_id, list(attempts))
            cfg = await self.config()
            r = self._round_cache
            attempts = self._attempts_cache[1] if self._attempts_cache and self._attempts_cache[0] == round_id else []
            if r is None or r["id"] != round_id:
                return ack(False, "closed")
            if r["status"] == "judging":
                if self.winner_ts is not None and self.buzz_round_id == r["id"]:
                    ts = normalize_buzz_ts(msg.get("ts"), arrival_ms, None) or arrival_ms
                    return ack(False, "late", late_by_ms=max(0, ts - self.winner_ts))
                return ack(False, "closed")
            if r["status"] != "open":
                return ack(False, "closed")
            if r["singer_player_id"] == player["id"]:
                return ack(False, "singer")  # the singer hears the song: no buzzing
            ts = normalize_buzz_ts(msg.get("ts"), arrival_ms, r["opens_at_ms"])
            if ts is None:
                return ack(False, "early")
            # Team list only matters for "everyone is out", not for this buzz.
            _, out, cooldown, _ = compute_lockout(
                [], attempts, cfg["max_attempts"], cfg["wrong_cooldown_sec"], song_time(r, arrival_ms)
            )
            if player["team_id"] in out:
                return ack(False, "out")
            if player["team_id"] in cooldown:
                return ack(False, "cooldown", left_ms=cooldown[player["team_id"]] - song_time(r, arrival_ms))
            added, first = self.collector.add(
                Buzz(player["id"], player["name"], player["team_id"], ts, arrival_ms)
            )
            if first:
                self.window_task = asyncio.create_task(self._close_window(r["id"], arrival_ms))
            return ack(True, "pending")

    async def _claim_singer(self, player: dict, round_id, claim: bool) -> dict:
        """'team' singer mode: a member of the singing team says 我來唱, before
        or during the song. First come, first served, and final — only the
        host can change the singer afterwards."""
        def ack(ok: bool, reason: str) -> dict:
            return {"type": "singer_ack", "game": KEY, "round_id": round_id, "ok": ok, "reason": reason}

        async with self._writing():
            async with get_pool().acquire() as conn:
                if (await self.config(conn))["singer_mode"] != "team":
                    return ack(False, "rotate")
                r = await self.current_round(conn)
                if r is None or r["id"] != round_id or r["status"] not in ("ready", "open"):
                    return ack(False, "closed")
                if r["singer_team_id"] != player["team_id"]:
                    return ack(False, "not_singer_team")
                if not claim or r["singer_player_id"] is not None:
                    return ack(False, "taken")
                if r["status"] == "open" and any(b.player_id == player["id"] for b in self.collector.ranked()):
                    return ack(False, "buzzed")
                await conn.execute(
                    "UPDATE eos_sg_rounds SET singer_player_id = $2 WHERE id = $1 AND singer_player_id IS NULL",
                    r["id"], player["id"],
                )
        broadcast_soon()
        return ack(True, "ok")

    async def _close_window(self, round_id: int, first_arrival_ms: int) -> None:
        try:
            # The window runs from when the first buzz *arrived*, not from
            # when its checks finished.
            await asyncio.sleep(max(0, first_arrival_ms + BUZZ_WINDOW_MS - now_ms()) / 1000)
            async with self._writing():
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
                    clock = rnd["song_clock"]
                    if clock.get("started_ms"):
                        clock = {"base_ms": clock["base_ms"] + max(0, first_arrival_ms - clock["started_ms"]), "started_ms": None}
                    rnd.update(status="judging", buzz=buzz, buzz_list=buzz_list, song_clock=clock)
                    return True

                # Who buzzed goes out instantly; the database write and the
                # full rebuild follow.
                send_patch_soon(show_winner)
                # The song clock stops at the first buzz: judging time doesn't count.
                await get_pool().execute(
                    """UPDATE eos_sg_rounds SET status = 'judging', buzz_player_id = $2,
                       buzz_player_name = $3, buzz_team_id = $4,
                       song_ms = song_ms + GREATEST(0, $5 - COALESCE(clock_started_ms, $5)), clock_started_ms = NULL
                       WHERE id = $1 AND status = 'open'""",
                    round_id, w.player_id, w.player_name, w.team_id, first_arrival_ms,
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
        async with self._writing():
            async with get_pool().acquire() as conn, conn.transaction():
                r = await self.current_round(conn)
                if r is not None and r["status"] != "revealed":
                    raise GameError(409, "目前題目還沒結束，請先公布答案或刪除本題")
                if not await conn.fetchval("SELECT 1 FROM eos_sg_songs WHERE id = $1", song_id):
                    raise GameError(404, "找不到歌曲")
                if singer_team_id is None:
                    singer_team_id = await self._next_singer_team(conn)
                    singer_player_id = None
                rotate = (await self.config(conn))["singer_mode"] == "rotate"
                if rotate and singer_player_id is None and singer_team_id is not None:
                    pick = (await self._next_singers(conn)).get(singer_team_id)
                    singer_player_id = pick["id"] if pick else None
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
        async with self._writing():
            r = await self._cached_round()
            if r is None:
                raise GameError(409, "目前沒有題目")
            if r["status"] != "ready":
                raise GameError(409, f"目前題目狀態為 {r['status']}，無法執行此操作")
            started = now_ms()  # the host's click also starts the headphone audio
            opens_at = started + BUZZ_OPEN_DELAY_MS
            round_id = r["id"]
            song = await self._song(r["song_id"])
            language = (song["language"] or None) if song and (await self.config())["language_hint"] else None
            self._clear_buzz()

            def opened(pub: dict) -> bool:
                rnd = (pub.get("game") or {}).get("round") if pub.get("active_game") == KEY else None
                if not rnd or rnd["id"] != round_id or rnd["status"] != "ready":
                    return False
                rnd.update(status="open", opens_at_ms=opens_at, language=language,
                           song_clock={"base_ms": 0, "started_ms": started})
                return True

            # Phones must learn opens_at well before it passes: tell them
            # first, write second (a failed write is undone by the broadcast).
            send_patch_soon(opened)
            try:
                done = await get_pool().execute(
                    """UPDATE eos_sg_rounds SET status = 'open', opens_at_ms = $2, song_ms = 0, clock_started_ms = $3
                       WHERE id = $1 AND status = 'ready'""",
                    round_id, opens_at, started,
                )
                if done.endswith(" 0"):
                    raise GameError(409, "題目狀態已改變，請重新整理")
            except Exception:
                broadcast_soon(invalidate=True)
                raise
        broadcast_soon(invalidate=True)
        return opens_at

    async def judge(self, correct: bool) -> dict:
        """答對 / 答錯. The outcome is worked out from the cache and sent to every
        screen first; the database is written after (all under the lock, so
        nothing can change in between)."""
        async with self._writing():
            r = await self._cached_round()
            if r is None:
                raise GameError(409, "目前沒有題目")
            if r["status"] != "judging":
                raise GameError(409, f"目前題目狀態為 {r['status']}，無法執行此操作")
            team_id = r["buzz_team_id"]
            if team_id is None:
                raise GameError(409, "搶答隊伍已不存在")
            round_id = r["id"]
            cfg = await self.config()
            attempts = await self._cached_attempts(round_id)
            verdict_at = now_ms()
            new_attempt = {"team_id": team_id, "player_name": r["buzz_player_name"] or "", "correct": correct,
                           "song_ms": r["song_ms"]}
            result: dict = {"correct": correct}
            base = bonus = 0
            singer_team = r["singer_team_id"]
            song = None
            if correct:
                song = await self._song(r["song_id"])
                base = points_for(cfg, song["difficulty"] if song else 3)
                bonus = int(cfg["singer_bonus"]) if singer_team is not None else 0  # any correct answer
                result.update(points=base, bonus=bonus, revealed=True)
                reason = "correct"
            else:
                team_ids = await self._cached_team_ids()
                wrong, out, cooldown, exhausted = compute_lockout(
                    team_ids, [*attempts, new_attempt], cfg["max_attempts"], cfg["wrong_cooldown_sec"], r["song_ms"]
                )
                if exhausted:
                    song = await self._song(r["song_id"])
                    result["revealed"] = True
                    reason = "exhausted"
                else:
                    resumed = verdict_at  # 答錯 also resumes the headphone audio
                    opens_at = resumed + BUZZ_OPEN_DELAY_MS
                    result.update(revealed=False, opens_at_ms=opens_at)
                    reason = None
            public_attempt = {k: new_attempt[k] for k in ("team_id", "player_name", "correct")}

            if reason is not None:  # revealed
                payload = await self.song_payload(song)
                if payload:
                    payload["media"] = cfg["reveal_media"] if payload["youtube_id"] else "cover"
                winner_team = team_id if correct else None
                winner_name = r["buzz_player_name"] if correct else None

                def patch(pub: dict) -> bool:
                    rnd = (pub.get("game") or {}).get("round") if pub.get("active_game") == KEY else None
                    if not rnd or rnd["id"] != round_id or rnd["status"] != "judging":
                        return False
                    attempts_pub = [*rnd["attempts"], public_attempt]
                    wrong_counts = dict(rnd["wrong_counts"])
                    if not correct:
                        wrong_counts[str(team_id)] = wrong_counts.get(str(team_id), 0) + 1
                    rnd.update(
                        status="revealed", buzz=None, buzz_list=[], attempts=attempts_pub, wrong_counts=wrong_counts,
                        locked_team_ids=[], cooldown_until_song={}, song=payload,
                        result={"reason": reason, "winner_team_id": winner_team, "winner_player_name": winner_name,
                                "points": base, "bonus": bonus},
                    )
                    for t in pub.get("teams") or []:
                        add = (base if t["id"] == team_id and correct else 0) + (bonus if t["id"] == singer_team else 0)
                        if add:
                            t["score"] += add
                            t["scores_by_game"] = {**t["scores_by_game"], KEY: t["scores_by_game"].get(KEY, 0) + add}
                    return True
            else:
                def patch(pub: dict) -> bool:
                    rnd = (pub.get("game") or {}).get("round") if pub.get("active_game") == KEY else None
                    if not rnd or rnd["id"] != round_id or rnd["status"] != "judging":
                        return False
                    rnd.update(
                        status="open", opens_at_ms=opens_at, buzz=None, buzz_list=[],
                        wrong_counts={str(k): v for k, v in wrong.items()},
                        locked_team_ids=sorted(out), cooldown_until_song={str(k): v for k, v in cooldown.items()},
                        song_clock={"base_ms": r["song_ms"], "started_ms": resumed},
                        attempts=[*rnd["attempts"], public_attempt],
                    )
                    return True

            self._clear_buzz()
            send_patch_soon(patch)  # every screen now; the write follows
            try:
                async with get_pool().acquire() as conn, conn.transaction():
                    await conn.execute(
                        """INSERT INTO eos_sg_attempts (round_id, team_id, player_id, player_name, correct, at_ms, song_ms)
                           VALUES ($1,$2,$3,$4,$5,$6,$7)""",
                        round_id, team_id, r["buzz_player_id"], r["buzz_player_name"] or "", correct, verdict_at, r["song_ms"],
                    )
                    if correct:
                        ref = f"round:{round_id}"
                        note = f"第{r['number']}題" + (f" {song['title']}" if song else "")
                        if base:
                            await scores.award(team_id, KEY, base, "correct", ref, note, conn)
                        if bonus:
                            await scores.award(singer_team, KEY, bonus, "singer_bonus", ref, note + " 演唱加分", conn)
                        done = await conn.execute(
                            """UPDATE eos_sg_rounds SET status = 'revealed', reveal_reason = 'correct',
                               winner_team_id = $2, winner_player_name = $3, points_awarded = $4,
                               bonus_awarded = $5, revealed_at = now() WHERE id = $1 AND status = 'judging'""",
                            round_id, team_id, r["buzz_player_name"], base, bonus,
                        )
                    elif reason == "exhausted":
                        done = await conn.execute(
                            """UPDATE eos_sg_rounds SET status = 'revealed', reveal_reason = 'exhausted',
                               revealed_at = now() WHERE id = $1 AND status = 'judging'""",
                            round_id,
                        )
                    else:
                        done = await conn.execute(
                            """UPDATE eos_sg_rounds SET status = 'open', opens_at_ms = $2, buzz_player_id = NULL,
                               buzz_player_name = NULL, buzz_team_id = NULL, clock_started_ms = $3
                               WHERE id = $1 AND status = 'judging'""",
                            round_id, opens_at, resumed,
                        )
                    if done.endswith(" 0"):
                        raise GameError(409, "題目狀態已改變，請重新整理")
            except Exception:
                broadcast_soon(invalidate=True)  # put every screen back to what's stored
                raise
        broadcast_soon(invalidate=True)
        return result

    async def undo(self) -> None:
        """Revert the most recent 答對/答錯 of the current round back to judging."""
        async with self._writing():
            async with get_pool().acquire() as conn, conn.transaction():
                r = await self.current_round(conn)
                if not await self._can_undo(conn, r):
                    raise GameError(409, "沒有可以撤銷的判定")
                last = await conn.fetchrow(
                    "SELECT * FROM eos_sg_attempts WHERE round_id = $1 ORDER BY id DESC LIMIT 1", r["id"]
                )
                await conn.execute("DELETE FROM eos_sg_attempts WHERE id = $1", last["id"])
                await scores.retract(KEY, f"round:{r['id']}", conn)
                # Back to judging that buzz: the song clock is frozen where it was then.
                await conn.execute(
                    """UPDATE eos_sg_rounds SET status = 'judging', buzz_player_id = $2, buzz_player_name = $3,
                       buzz_team_id = $4, winner_team_id = NULL, winner_player_name = NULL,
                       points_awarded = 0, bonus_awarded = 0, reveal_reason = NULL, revealed_at = NULL,
                       song_ms = COALESCE($5, song_ms), clock_started_ms = NULL
                       WHERE id = $1""",
                    r["id"], last["player_id"], last["player_name"], last["team_id"], last["song_ms"],
                )
            self._clear_buzz()
            self.buzz_list = [{"player_id": last["player_id"], "player_name": last["player_name"],
                               "team_id": last["team_id"], "delta_ms": 0}]
            self.buzz_round_id = r["id"]
        await broadcast()

    async def reveal(self) -> None:
        async with self._writing():
            async with get_pool().acquire() as conn:
                r = await self._require_round(conn, ("ready", "open", "judging"))
                await conn.execute(
                    """UPDATE eos_sg_rounds SET status = 'revealed', reveal_reason = 'skipped',
                       revealed_at = now() WHERE id = $1""",
                    r["id"],
                )
            self._clear_buzz()
        await broadcast()

    async def singer_cheat(self) -> None:
        """The singer broke the rules: skip the question, nobody scores.
        Also works after the reveal — it takes back the points already given."""
        async with self._writing():
            async with get_pool().acquire() as conn, conn.transaction():
                r = await self._require_round(conn)
                if r["singer_team_id"] is None:
                    raise GameError(409, "本題沒有演唱隊伍")
                if r["reveal_reason"] == "cheat":
                    raise GameError(409, "本題已判定作弊")
                await scores.retract(KEY, f"round:{r['id']}", conn)
                await conn.execute(
                    """UPDATE eos_sg_rounds SET status = 'revealed', reveal_reason = 'cheat',
                       winner_team_id = NULL, winner_player_name = NULL, points_awarded = 0, bonus_awarded = 0,
                       buzz_player_id = NULL, buzz_player_name = NULL, buzz_team_id = NULL,
                       revealed_at = COALESCE(revealed_at, now()) WHERE id = $1""",
                    r["id"],
                )
            self._clear_buzz()
        await broadcast()

    async def delete_round(self) -> None:
        async with self._writing():
            async with get_pool().acquire() as conn, conn.transaction():
                r = await self._require_round(conn)
                await scores.retract(KEY, f"round:{r['id']}", conn)
                await conn.execute("DELETE FROM eos_sg_rounds WHERE id = $1", r["id"])
            self._clear_buzz()
        await broadcast()

    async def set_singer(self, team_id: int | None, player_id: int | None, auto: bool = False) -> None:
        """auto: pick the team's next singer in rotation (e.g. after changing the team)."""
        async with self._writing():
            async with get_pool().acquire() as conn:
                r = await self._require_round(conn, ("ready", "open", "judging"))
                rotate = (await self.config(conn))["singer_mode"] == "rotate"
                if auto and rotate and player_id is None and team_id is not None:
                    # Rotation as if this round hadn't picked anyone yet.
                    pick = await self._next_singer_excluding(conn, team_id, r["id"])
                    player_id = pick["id"] if pick else None
                await self._validate_singer(conn, team_id, player_id)
                await conn.execute(
                    "UPDATE eos_sg_rounds SET singer_team_id = $2, singer_player_id = $3 WHERE id = $1",
                    r["id"], team_id, player_id,
                )
        await broadcast()

    async def reset(self, conn: asyncpg.Connection) -> None:
        await conn.execute("DELETE FROM eos_sg_rounds")
        self._clear_buzz()
        self._dirty()


game = SingGuessGame()
