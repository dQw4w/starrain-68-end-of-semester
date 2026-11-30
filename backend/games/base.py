"""Contract every game module implements.

A game plugs into the platform by:
  * subclassing GameModule and registering an instance in games/__init__.py
  * (optionally) providing schema.sql — its own tables, prefixed with its key
  * (optionally) providing a FastAPI router, mounted under
    /api/admin/games/<key>/... (admin) and /api/games/<key>/... (public)
  * awarding points ONLY via core.scores.award(game_key=self.key, ...), which
    is what makes the scoreboard shared across games
  * calling core.state.broadcast() after it changes anything

The frontend counterpart lives in frontend/src/games/<key>/ and is
registered in frontend/src/games/registry.tsx.
"""
from pathlib import Path

import asyncpg
from fastapi import APIRouter


class GameModule:
    key: str = ""
    title: str = ""
    schema_path: Path | None = None
    admin_router: APIRouter | None = None
    public_router: APIRouter | None = None

    async def migrate(self, conn: asyncpg.Connection) -> None:
        if self.schema_path and self.schema_path.exists():
            await conn.execute(self.schema_path.read_text())

    async def startup(self) -> None:
        """Called once after migrations."""

    async def public_state(self) -> dict:
        """Snapshot for displays + phones (only sent while this game is active).
        Must not leak answers."""
        return {}

    async def admin_state(self) -> dict:
        """Snapshot for the admin page (always sent)."""
        return {}

    async def private_states(self, player_ids: set[int]) -> dict[int, dict]:
        """Per-player data that must NOT go to everyone (e.g. a secret word
        only some players may see). Sent to each online player as
        {"type": "private", "game": key, "state": ...} with every broadcast
        while this game is active, and when a player connects."""
        return {}

    async def handle_ws(self, role: str, player: dict | None, msg: dict, arrival_ms: int) -> dict | None:
        """A WebSocket message addressed to this game ({"game": key, ...}).
        `player` is the fresh DB row for player sockets. Return value, if
        any, is sent back to that socket only."""
        return None

    async def reset(self, conn: asyncpg.Connection) -> None:
        """Wipe this game's progress (its rows). The platform clears its
        score_events separately."""
