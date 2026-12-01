"""WebSocket endpoint: /ws?role=display|player|admin&token=...

Client -> server:
  {"type": "ping", "t0": <client ms>}           clock sync + keepalive
  {"type": "game", "game": <key>, ...}           routed to that game module
Server -> client:
  {"type": "pong", "t0": ..., "server_ms": ...}
  {"type": "state", "state": <public state>}       displays + players
  {"type": "admin_state", "state": <admin state>}  admins
  {"type": "display_cmd", "action": ...}           displays
  {"type": "kicked"}                               player removed
  + whatever a game's handle_ws returns
"""
import json

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from loguru import logger

import auth
from auth import get_player_by_token, is_valid_session
from core.clock import now_ms
from core.hub import hub
from core.state import admin_state, broadcast_soon, public_state, send_private
from games import GAMES

router = APIRouter()


async def _reject(ws: WebSocket) -> None:
    """Bad/expired token. Say so in a message as well as the close code: some
    proxies turn an immediate close into a generic 1006, and a page that never
    sees 4401 would just reconnect forever (flapping 斷線/已連線)."""
    try:
        await ws.send_json({"type": "auth_failed"})
        await ws.close(code=4401)
    except Exception:
        pass


@router.websocket("/ws")
async def websocket_endpoint(ws: WebSocket, role: str = "display", token: str = ""):
    await ws.accept()
    player = None
    if role == "admin":
        if not await is_valid_session(token):
            await _reject(ws)
            return
    elif role == "player":
        player = await get_player_by_token(token)
        if player is None:
            await _reject(ws)
            return
        player_version = auth.players_version
    else:
        role = "display"

    hub.add(role, ws, player["id"] if player else None)
    try:
        if role == "admin":
            await hub.send(ws, {"type": "admin_state", "state": await admin_state()})
        else:
            pub = await public_state()
            await hub.send(ws, {"type": "state", "state": pub})
            if player:
                await send_private(pub["active_game"], {player["id"]})
        if player:
            broadcast_soon()  # admin sees the player come online

        while True:
            raw = await ws.receive_text()
            arrival = now_ms()
            try:
                msg = json.loads(raw)
            except ValueError:
                continue
            mtype = msg.get("type")
            if mtype == "ping":
                await hub.send(ws, {"type": "pong", "t0": msg.get("t0"), "server_ms": now_ms()})
            elif mtype == "game":
                game = GAMES.get(msg.get("game"))
                if game is None:
                    continue
                if player is not None and player_version != auth.players_version:
                    # The admin moved/renamed/removed someone: re-read.
                    player_version = auth.players_version
                    player = await get_player_by_token(token)
                    if player is None:
                        await hub.send(ws, {"type": "kicked"})
                        break
                reply = await game.handle_ws(role, player, msg, arrival)
                if reply is not None:
                    await hub.send(ws, reply)
    except WebSocketDisconnect:
        pass
    except Exception:
        logger.exception("websocket error")
    finally:
        hub.remove(ws)
        if player:
            broadcast_soon()
