"""Platform-level admin endpoints: login, teams, players, active game,
shared scoreboard, resets, display remote-control."""
import re
from typing import Literal

import asyncpg
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from auth import create_session, delete_session, players_changed, require_admin, verify_admin_pin
from core import scores
from core.hub import hub
from core.state import admin_state, broadcast, invalidate_event, is_special_screen, set_active_game
from db import get_pool
from games import GAMES

router = APIRouter(prefix="/api/admin")


class LoginIn(BaseModel):
    pin: str


@router.post("/login")
async def login(body: LoginIn):
    if not verify_admin_pin(body.pin):
        raise HTTPException(401, "PIN 錯誤")
    return {"token": await create_session()}


@router.post("/logout")
async def logout(token: str = Depends(require_admin)):
    await delete_session(token)
    return {"ok": True}


@router.get("/session", dependencies=[Depends(require_admin)])
async def check_session():
    """Cheap "is my login still valid?" (the page asks when its socket keeps dropping)."""
    return {"ok": True}


@router.get("/state", dependencies=[Depends(require_admin)])
async def get_admin_state():
    return await admin_state()


# --------------------------------------------------------------- event
class EventIn(BaseModel):
    event_title: str | None = Field(default=None, max_length=60)
    join_url: str | None = Field(default=None, max_length=200)
    score_mode: Literal["combined", "separate"] | None = None
    active_game: str | None = None
    set_active_game: bool = False


@router.put("/event", dependencies=[Depends(require_admin)])
async def update_event(body: EventIn):
    if body.event_title is not None:
        await get_pool().execute(
            "UPDATE eos_event_state SET event_title = $1 WHERE id = 1", body.event_title.strip() or "期末遊戲大會"
        )
    if body.join_url is not None:
        url = body.join_url.strip().rstrip("/")
        if url.endswith("/play"):
            url = url[: -len("/play")]
        if url and not re.match(r"^https?://", url):
            url = "http://" + url
        await get_pool().execute("UPDATE eos_event_state SET join_url = $1 WHERE id = 1", url)
    if body.score_mode is not None:
        await get_pool().execute("UPDATE eos_event_state SET score_mode = $1 WHERE id = 1", body.score_mode)
    invalidate_event()
    if body.set_active_game:
        if body.active_game is not None and body.active_game not in GAMES and not is_special_screen(body.active_game):
            raise HTTPException(404, "沒有這個遊戲")
        await set_active_game(body.active_game)
    await broadcast()
    return {"ok": True}


# --------------------------------------------------------------- teams
class TeamIn(BaseModel):
    name: str = Field(min_length=1, max_length=30)
    color: str = Field(default="#3b82f6", pattern=r"^#[0-9a-fA-F]{6}$")
    sort_order: int | None = None


@router.post("/teams", dependencies=[Depends(require_admin)])
async def create_team(body: TeamIn):
    pool = get_pool()
    order = body.sort_order
    if order is None:
        order = await pool.fetchval("SELECT COALESCE(max(sort_order), 0) + 1 FROM eos_teams")
    try:
        tid = await pool.fetchval(
            "INSERT INTO eos_teams (name, color, sort_order) VALUES ($1, $2, $3) RETURNING id",
            body.name.strip(), body.color, order,
        )
    except asyncpg.UniqueViolationError:
        raise HTTPException(409, "隊名重複")
    await broadcast()
    return {"id": tid}


@router.put("/teams/{team_id}", dependencies=[Depends(require_admin)])
async def update_team(team_id: int, body: TeamIn):
    try:
        await get_pool().execute(
            "UPDATE eos_teams SET name = $2, color = $3, sort_order = COALESCE($4, sort_order) WHERE id = $1",
            team_id, body.name.strip(), body.color, body.sort_order,
        )
    except asyncpg.UniqueViolationError:
        raise HTTPException(409, "隊名重複")
    await broadcast()
    return {"ok": True}


@router.delete("/teams/{team_id}", dependencies=[Depends(require_admin)])
async def delete_team(team_id: int):
    pool = get_pool()
    player_ids = [r["id"] for r in await pool.fetch("SELECT id FROM eos_players WHERE team_id = $1", team_id)]
    await pool.execute("DELETE FROM eos_teams WHERE id = $1", team_id)
    players_changed()
    for pid in player_ids:
        await hub.kick_player(pid)
    await broadcast()
    return {"ok": True}


# ------------------------------------------------------------- players
class PlayerUpdateIn(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=20)
    team_id: int | None = None


@router.put("/players/{player_id}", dependencies=[Depends(require_admin)])
async def update_player(player_id: int, body: PlayerUpdateIn):
    pool = get_pool()
    try:
        if body.name is not None:
            await pool.execute("UPDATE eos_players SET name = $2 WHERE id = $1", player_id, " ".join(body.name.split()))
            players_changed()
        if body.team_id is not None:
            await pool.execute("UPDATE eos_players SET team_id = $2 WHERE id = $1", player_id, body.team_id)
            players_changed()
    except asyncpg.UniqueViolationError:
        raise HTTPException(409, "名字重複")
    except asyncpg.ForeignKeyViolationError:
        raise HTTPException(404, "找不到隊伍")
    await hub.to_player(player_id, {"type": "me_changed"})
    await broadcast()
    return {"ok": True}


@router.delete("/players/{player_id}", dependencies=[Depends(require_admin)])
async def delete_player(player_id: int):
    await get_pool().execute("DELETE FROM eos_players WHERE id = $1", player_id)
    players_changed()
    await hub.kick_player(player_id)
    await broadcast()
    return {"ok": True}


# -------------------------------------------------------------- scores
class ScoreIn(BaseModel):
    team_id: int
    points: int = Field(ge=-100000, le=100000)
    note: str = Field(default="", max_length=100)
    # Which game's scoreboard the adjustment counts toward ("manual" = none in
    # particular; it then only shows up in the combined total).
    game_key: str = "manual"


@router.post("/scores", dependencies=[Depends(require_admin)])
async def adjust_score(body: ScoreIn):
    if body.points == 0:
        raise HTTPException(400, "分數不可為 0")
    if body.game_key != "manual" and body.game_key not in GAMES:
        raise HTTPException(404, "沒有這個遊戲")
    try:
        await scores.award(body.team_id, body.game_key, body.points, "manual", None, body.note.strip())
    except asyncpg.ForeignKeyViolationError:
        raise HTTPException(404, "找不到隊伍")
    await broadcast()
    return {"ok": True}


@router.get("/scores", dependencies=[Depends(require_admin)])
async def score_log(limit: int = 200):
    rows = await get_pool().fetch(
        """SELECT s.id, s.team_id, s.game_key, s.points, s.reason, s.note, s.created_at
           FROM eos_score_events s ORDER BY s.id DESC LIMIT $1""",
        min(max(limit, 1), 1000),
    )
    return [dict(r) for r in rows]


@router.delete("/scores/{event_id}", dependencies=[Depends(require_admin)])
async def delete_score_event(event_id: int):
    """Only manual adjustments can be deleted here — game-awarded points
    are retracted through the game itself (e.g. 撤銷判定) so the game's own
    records stay consistent."""
    deleted = await get_pool().fetchval(
        "DELETE FROM eos_score_events WHERE id = $1 AND reason = 'manual' RETURNING id", event_id
    )
    if deleted is None:
        raise HTTPException(400, "只能刪除手動調整的分數")
    await broadcast()
    return {"ok": True}


# --------------------------------------------------------------- resets
class ResetIn(BaseModel):
    game_key: str | None = None  # None => every game
    clear_manual_scores: bool = False
    clear_players: bool = False


@router.post("/reset", dependencies=[Depends(require_admin)])
async def reset(body: ResetIn):
    targets = [GAMES[body.game_key]] if body.game_key else list(GAMES.values())
    if body.game_key and body.game_key not in GAMES:
        raise HTTPException(404, "沒有這個遊戲")
    pool = get_pool()
    async with pool.acquire() as conn, conn.transaction():
        for g in targets:
            await g.reset(conn)
            await scores.clear_game(g.key, conn)
        if body.clear_manual_scores:
            await scores.clear_manual(conn)
        kicked: list[int] = []
        if body.clear_players:
            kicked = [r["id"] for r in await conn.fetch("DELETE FROM eos_players RETURNING id")]
    if kicked:
        players_changed()  # after commit, so a re-read can't see the old rows
    for pid in kicked:
        await hub.kick_player(pid)
    await broadcast()
    return {"ok": True}


# --------------------------------------------------- display remote-control
class DisplayCmdIn(BaseModel):
    action: str = Field(pattern=r"^(play|pause|restart|mute|unmute|reload)$")


@router.post("/display", dependencies=[Depends(require_admin)])
async def display_cmd(body: DisplayCmdIn):
    await hub.to_displays({"type": "display_cmd", "action": body.action})
    return {"ok": True}
