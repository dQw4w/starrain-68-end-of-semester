import hmac
import secrets
import time
from datetime import datetime, timedelta, timezone

from fastapi import Header, HTTPException

from config import ADMIN_PIN, SESSION_TTL_HOURS
from db import get_pool


def verify_admin_pin(pin: str) -> bool:
    return hmac.compare_digest(pin.encode(), ADMIN_PIN.encode())


async def create_session() -> str:
    token = secrets.token_urlsafe(32)
    expires_at = datetime.now(timezone.utc) + timedelta(hours=SESSION_TTL_HOURS)
    await get_pool().execute(
        "INSERT INTO eos_admin_sessions (token, expires_at) VALUES ($1, $2)", token, expires_at
    )
    return token


# token -> monotonic time it was last confirmed in the database. Every admin
# request checks its session; with a remote database that check alone costs a
# round trip (~150 ms) before the request even starts. Single process: a
# session confirmed recently is trusted without asking again, and logging out
# drops it here too. The database check (which also slides the expiry) runs
# at most every _RECHECK_SECONDS per session.
_confirmed: dict[str, float] = {}
_RECHECK_SECONDS = 300


async def delete_session(token: str) -> None:
    _confirmed.pop(token, None)
    await get_pool().execute("DELETE FROM eos_admin_sessions WHERE token = $1", token)


async def is_valid_session(token: str) -> bool:
    """Valid = exists and not expired. Using a session extends it (sliding
    expiry), so a laptop that stays logged in during the event never expires
    mid-game; only one left unused for SESSION_TTL_HOURS does."""
    if not token:
        return False
    seen = _confirmed.get(token)
    if seen is not None and time.monotonic() - seen < _RECHECK_SECONDS:
        return True
    ok = bool(
        await get_pool().fetchval(
            """UPDATE eos_admin_sessions SET expires_at = now() + make_interval(hours => $2)
               WHERE token = $1 AND expires_at > now() RETURNING 1""",
            token, SESSION_TTL_HOURS,
        )
    )
    if ok:
        _confirmed[token] = time.monotonic()
    else:
        _confirmed.pop(token, None)
    return ok


def _bearer(authorization: str) -> str:
    if not authorization.startswith("Bearer "):
        return ""
    return authorization.removeprefix("Bearer ").strip()


async def require_admin(authorization: str = Header(default="")) -> str:
    token = _bearer(authorization)
    if not await is_valid_session(token):
        raise HTTPException(status_code=401, detail="請重新登入管理員")
    return token


# Bumped whenever any player/team row changes, so open WebSockets know their
# cached player info is stale (instead of re-reading it on every message).
players_version = 0


def players_changed() -> None:
    global players_version
    players_version += 1


async def get_player_by_token(token: str) -> dict | None:
    if not token:
        return None
    row = await get_pool().fetchrow(
        """SELECT p.id, p.name, p.team_id, t.name AS team_name, t.color AS team_color
           FROM eos_players p JOIN eos_teams t ON t.id = p.team_id WHERE p.token = $1""",
        token,
    )
    return dict(row) if row else None


async def require_player(x_player_token: str = Header(default="")) -> dict:
    player = await get_player_by_token(x_player_token)
    if player is None:
        raise HTTPException(status_code=401, detail="找不到玩家，請重新加入")
    return player
