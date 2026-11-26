"""Endpoints for displays and player phones (no admin auth)."""
import secrets

import asyncpg
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from auth import players_changed, require_player
from core.hub import hub
from core.state import broadcast, public_state
from db import get_pool

router = APIRouter(prefix="/api")


@router.get("/state")
async def get_state():
    return await public_state()


@router.get("/teams")
async def list_teams():
    rows = await get_pool().fetch("SELECT id, name, color FROM eos_teams ORDER BY sort_order, id")
    return [dict(r) for r in rows]


class JoinIn(BaseModel):
    name: str = Field(min_length=1, max_length=20)
    team_id: int


@router.post("/players")
async def join(body: JoinIn):
    name = " ".join(body.name.split())
    if not name:
        raise HTTPException(400, "請輸入名字")
    pool = get_pool()
    if not await pool.fetchval("SELECT 1 FROM eos_teams WHERE id = $1", body.team_id):
        raise HTTPException(404, "找不到隊伍")
    token = secrets.token_urlsafe(24)
    try:
        row = await pool.fetchrow(
            "INSERT INTO eos_players (token, name, team_id) VALUES ($1, $2, $3) RETURNING id, name, team_id",
            token, name, body.team_id,
        )
    except asyncpg.UniqueViolationError:
        raise HTTPException(409, "這個名字已經有人用了，請換一個（例如加上姓氏或綽號）")
    await broadcast()
    return {"token": token, "player": dict(row)}


@router.get("/players/me")
async def me(player: dict = Depends(require_player)):
    return player


@router.delete("/players/me")
async def leave(player: dict = Depends(require_player)):
    await get_pool().execute("DELETE FROM eos_players WHERE id = $1", player["id"])
    players_changed()
    await hub.kick_player(player["id"])
    await broadcast()
    return {"ok": True}
