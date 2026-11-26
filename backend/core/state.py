"""Platform-level state snapshots + broadcasting.

public state  -> displays and player phones
admin state   -> admin pages (public state + players + every game's admin view)
"""
import asyncio

from loguru import logger

import config
from core.clock import now_ms
from core.hub import hub
from core.scores import team_scores
from db import get_pool

# Non-game screens the admin can put on the display / phones.
SPECIAL_SCREENS = {"__podium"}


async def get_event() -> dict:
    row = await get_pool().fetchrow("SELECT event_title, active_game, join_url FROM eos_event_state WHERE id = 1")
    return dict(row)


async def set_active_game(key: str | None) -> None:
    await get_pool().execute(
        "UPDATE eos_event_state SET active_game = $1, updated_at = now() WHERE id = 1", key
    )


async def public_state() -> dict:
    from games import GAMES  # late import: game modules import this module

    event = await get_event()
    active = event["active_game"] if event["active_game"] in GAMES or event["active_game"] in SPECIAL_SCREENS else None
    game_state = None
    if active in GAMES:
        try:
            game_state = await GAMES[active].public_state()
        except Exception:
            logger.exception("public_state failed for {}", active)
    return {
        "event_title": event["event_title"],
        "join_url": event["join_url"] or config.PUBLIC_URL,
        "join_url_custom": event["join_url"],
        "active_game": active,
        "games": [{"key": g.key, "title": g.title} for g in GAMES.values()],
        "teams": await team_scores(),
        "game": game_state,
        "server_ms": now_ms(),
    }


async def admin_state(public: dict | None = None) -> dict:
    from games import GAMES

    public = public or await public_state()
    online = hub.online_player_ids()
    players = await get_pool().fetch(
        "SELECT id, name, team_id, created_at FROM eos_players ORDER BY team_id, lower(name)"
    )
    games_admin = {}
    for g in GAMES.values():
        try:
            games_admin[g.key] = await g.admin_state()
        except Exception:
            logger.exception("admin_state failed for {}", g.key)
            games_admin[g.key] = None
    return {
        **public,
        "players": [{**dict(p), "online": p["id"] in online} for p in players],
        "games_admin": games_admin,
    }


_broadcast_lock = asyncio.Lock()
_dirty = False


async def broadcast() -> None:
    """Push fresh snapshots to everyone. Calls that arrive while one is in
    flight coalesce into a single follow-up broadcast, and snapshots are
    never sent out of order."""
    global _dirty
    _dirty = True
    if _broadcast_lock.locked():
        return
    async with _broadcast_lock:
        while _dirty:
            _dirty = False
            try:
                pub = await public_state()
                adm = await admin_state(pub)
                await hub.to_public({"type": "state", "state": pub})
                await hub.to_admins({"type": "admin_state", "state": adm})
            except Exception:
                logger.exception("broadcast failed")


def broadcast_soon() -> None:
    asyncio.get_running_loop().create_task(broadcast())
