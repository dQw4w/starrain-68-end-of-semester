"""Platform-level state snapshots + broadcasting.

public state  -> displays and player phones
admin state   -> admin pages (public state + players + every game's admin view)
"""
import asyncio
import copy
from typing import Callable

from loguru import logger

import config
from core.clock import now_ms
from core.hub import hub
from core.scores import team_scores
from db import get_pool

# Non-game screens the admin can put on the display / phones:
#   "__podium"         final ranking (combined scores)
#   "__podium:<game>"  one game's ranking (for score_mode "separate")
PODIUM = "__podium"


def is_special_screen(key: str | None) -> bool:
    from games import GAMES

    if key == PODIUM:
        return True
    return bool(key) and key.startswith(PODIUM + ":") and key.split(":", 1)[1] in GAMES


# The event row changes only through this app (single instance), so keep it in
# memory instead of re-reading it on every snapshot.
_event: dict | None = None


async def get_event() -> dict:
    global _event
    if _event is None:
        row = await get_pool().fetchrow("SELECT event_title, active_game, join_url, score_mode FROM eos_event_state WHERE id = 1")
        _event = dict(row)
    return dict(_event)


def invalidate_event() -> None:
    global _event
    _event = None


async def set_active_game(key: str | None) -> None:
    await get_pool().execute(
        "UPDATE eos_event_state SET active_game = $1, updated_at = now() WHERE id = 1", key
    )
    invalidate_event()


async def public_state() -> dict:
    from games import GAMES  # late import: game modules import this module

    event = await get_event()
    active = event["active_game"] if event["active_game"] in GAMES or is_special_screen(event["active_game"]) else None

    async def game_state():
        if active not in GAMES:
            return None
        try:
            return await GAMES[active].public_state()
        except Exception:
            logger.exception("public_state failed for {}", active)
            return None

    # Independent queries run concurrently (each on its own pool connection):
    # with a remote database, latency adds up per sequential round trip.
    teams, game = await asyncio.gather(team_scores(), game_state())
    return {
        "event_title": event["event_title"],
        "score_mode": event["score_mode"],
        "join_url": event["join_url"] or config.PUBLIC_URL,
        "join_url_custom": event["join_url"],
        "active_game": active,
        "games": [{"key": g.key, "title": g.title} for g in GAMES.values()],
        "teams": teams,
        "game": game,
        "server_ms": now_ms(),
    }


async def admin_state(public: dict | None = None) -> dict:
    from games import GAMES

    async def game_admin(g):
        try:
            return await g.admin_state()
        except Exception:
            logger.exception("admin_state failed for {}", g.key)
            return None

    games = list(GAMES.values())
    public_coro = public_state() if public is None else asyncio.sleep(0, public)
    public, players, *admins = await asyncio.gather(
        public_coro,
        get_pool().fetch("SELECT id, name, team_id, created_at FROM eos_players ORDER BY team_id, lower(name)"),
        *[game_admin(g) for g in games],
    )
    online = hub.online_player_ids()
    games_admin = {g.key: a for g, a in zip(games, admins)}
    return {
        **public,
        "players": [{**dict(p), "online": p["id"] in online} for p in players],
        "games_admin": games_admin,
    }


_broadcast_lock = asyncio.Lock()
_dirty = False
# Last public snapshot sent, and a counter bumped by push_patch(): a snapshot
# whose build started before a patch is stale and must not be sent after it.
_last_public: dict | None = None
_last_admin: dict | None = None  # = public snapshot + admin-only fields
_generation = 0


async def send_patch(patch: Callable[[dict], bool | None]) -> None:
    """Fast path for time-critical moments (e.g. "who buzzed"): apply `patch`
    to a copy of the last public snapshot and send it right away — no database
    round trips. `patch` returns False to skip. Follow up with
    broadcast(invalidate=True) once the change is committed."""
    global _last_public, _last_admin, _generation
    if _last_public is None:
        return
    pub = copy.deepcopy(_last_public)
    if patch(pub) is False:
        return
    pub["server_ms"] = now_ms()
    _generation += 1
    _last_public = pub
    # The admin snapshot embeds the public one: the same patch applies, so
    # the host's screen moves together with the projector.
    adm = None
    if _last_admin is not None:
        adm = copy.deepcopy(_last_admin)
        if patch(adm) is False:
            adm = None
        else:
            adm["server_ms"] = pub["server_ms"]
            _last_admin = adm
    await hub.to_public({"type": "state", "state": pub})
    if adm is not None:
        await hub.to_admins({"type": "admin_state", "state": adm})


_tasks: set[asyncio.Task] = set()


async def send_private(active_game: str | None, player_ids: set[int] | None = None) -> None:
    """Each online player's private state for the active game (see GameModule.private_states)."""
    from games import GAMES

    game = GAMES.get(active_game or "")
    if game is None:
        return
    ids = hub.online_player_ids() if player_ids is None else player_ids
    if not ids:
        return
    try:
        states = await game.private_states(ids)
    except Exception:
        logger.exception("private_states failed for {}", game.key)
        return
    await asyncio.gather(*(
        hub.to_player(pid, {"type": "private", "game": game.key, "state": st}) for pid, st in states.items()
    ))


def send_patch_soon(patch: Callable[[dict], bool | None]) -> None:
    """send_patch() without waiting for the sockets (callers hold game locks)."""
    t = asyncio.get_running_loop().create_task(send_patch(patch))
    _tasks.add(t)
    t.add_done_callback(_tasks.discard)


async def broadcast(invalidate: bool = False) -> None:
    """Push fresh snapshots to everyone. Calls that arrive while one is in
    flight coalesce into a single follow-up broadcast, and snapshots are
    never sent out of order. invalidate=True: anything being built right now
    may predate the caller's change (and a patch already sent), so drop it."""
    global _dirty, _last_public, _last_admin, _generation
    _dirty = True
    if invalidate:
        _generation += 1
    if _broadcast_lock.locked():
        return
    async with _broadcast_lock:
        while _dirty:
            _dirty = False
            try:
                gen = _generation
                pub = await public_state()
                if gen != _generation:  # built from data older than a patch/change: rebuild
                    _dirty = True
                    continue
                # Phones + projector first; the (bigger) admin snapshot is
                # built while theirs is on the wire.
                adm_task = asyncio.create_task(admin_state(pub))
                _last_public = pub
                await hub.to_public({"type": "state", "state": pub})
                await send_private(pub["active_game"])
                adm = await adm_task
                if gen != _generation:  # a patch went out meanwhile: don't send older data after it
                    _dirty = True
                    continue
                _last_admin = adm
                await hub.to_admins({"type": "admin_state", "state": adm})
            except Exception:
                logger.exception("broadcast failed")


def broadcast_soon(invalidate: bool = False) -> None:
    """broadcast() in the background (the caller doesn't wait for the rebuild)."""
    global _generation
    if invalidate:  # synchronously: builds already in flight are stale now
        _generation += 1
    asyncio.get_running_loop().create_task(broadcast())
