"""In-memory WebSocket hub.

Single-process by design (one container, one live event). Every client gets
full state snapshots instead of diffs, so reconnecting is trivial: the server
just sends the current snapshot on connect.
"""
import asyncio
import json
from typing import Any

from fastapi import WebSocket
from loguru import logger


class Hub:
    def __init__(self) -> None:
        self.displays: set[WebSocket] = set()
        self.admins: set[WebSocket] = set()
        self.players: dict[int, set[WebSocket]] = {}

    def add(self, role: str, ws: WebSocket, player_id: int | None = None) -> None:
        if role == "admin":
            self.admins.add(ws)
        elif role == "player" and player_id is not None:
            self.players.setdefault(player_id, set()).add(ws)
        else:
            self.displays.add(ws)

    def remove(self, ws: WebSocket) -> None:
        self.displays.discard(ws)
        self.admins.discard(ws)
        for pid in list(self.players):
            self.players[pid].discard(ws)
            if not self.players[pid]:
                del self.players[pid]

    def online_player_ids(self) -> set[int]:
        return set(self.players)

    @staticmethod
    async def _send(ws: WebSocket, data: str) -> bool:
        try:
            await asyncio.wait_for(ws.send_text(data), timeout=5)
            return True
        except Exception:
            return False

    async def _send_many(self, sockets: list[WebSocket], payload: dict[str, Any]) -> None:
        if not sockets:
            return
        data = json.dumps(payload, ensure_ascii=False, default=str)
        results = await asyncio.gather(*(self._send(ws, data) for ws in sockets))
        for ws, ok in zip(sockets, results):
            if not ok:
                self.remove(ws)

    async def send(self, ws: WebSocket, payload: dict[str, Any]) -> None:
        if not await self._send(ws, json.dumps(payload, ensure_ascii=False, default=str)):
            self.remove(ws)

    async def to_public(self, payload: dict[str, Any]) -> None:
        """Displays + all players."""
        sockets = list(self.displays) + [ws for group in self.players.values() for ws in group]
        await self._send_many(sockets, payload)

    async def to_admins(self, payload: dict[str, Any]) -> None:
        await self._send_many(list(self.admins), payload)

    async def to_displays(self, payload: dict[str, Any]) -> None:
        await self._send_many(list(self.displays), payload)

    async def to_player(self, player_id: int, payload: dict[str, Any]) -> None:
        await self._send_many(list(self.players.get(player_id, ())), payload)

    async def kick_player(self, player_id: int) -> None:
        sockets = list(self.players.pop(player_id, ()))
        await self._send_many(sockets, {"type": "kicked"})
        for ws in sockets:
            try:
                await ws.close(code=4401)
            except Exception:
                logger.debug("close after kick failed")


hub = Hub()
