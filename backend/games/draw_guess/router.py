"""你畫我猜 admin API — mounted at /api/admin/games/draw_guess."""
import re

import asyncpg
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from auth import require_admin
from core.state import broadcast
from db import get_pool
from games.draw_guess.engine import GameError, clean_aliases, game

admin_router = APIRouter(dependencies=[Depends(require_admin)])


def _http(e: GameError) -> HTTPException:
    return HTTPException(status_code=e.status, detail=e.message)


# ------------------------------------------------------------------ words
class WordIn(BaseModel):
    word: str = Field(min_length=1, max_length=60)
    aliases: list[str] = Field(default_factory=list, max_length=20)
    category: str = Field(default="", max_length=40)


_WORDS_SQL = """SELECT w.id, w.word, w.aliases, w.category,
                      (SELECT count(*) FROM eos_dg_questions q WHERE q.word_id = w.id)::int AS times_used
               FROM eos_dg_words w"""


@admin_router.get("/words")
async def list_words():
    rows = await get_pool().fetch(_WORDS_SQL + " ORDER BY w.category, w.id")
    return [{**dict(r), "aliases": list(r["aliases"])} for r in rows]


@admin_router.post("/words")
async def create_word(body: WordIn):
    word = " ".join(body.word.split())
    try:
        wid = await get_pool().fetchval(
            "INSERT INTO eos_dg_words (word, aliases, category) VALUES ($1, $2, $3) RETURNING id",
            word, clean_aliases(word, body.aliases), body.category.strip(),
        )
    except asyncpg.UniqueViolationError:
        raise HTTPException(409, "這個詞已經在題庫裡了")
    await broadcast()
    return {"id": wid}


@admin_router.put("/words/{word_id}")
async def update_word(word_id: int, body: WordIn):
    word = " ".join(body.word.split())
    try:
        done = await get_pool().fetchval(
            "UPDATE eos_dg_words SET word = $2, aliases = $3, category = $4 WHERE id = $1 RETURNING id",
            word_id, word, clean_aliases(word, body.aliases), body.category.strip(),
        )
    except asyncpg.UniqueViolationError:
        raise HTTPException(409, "這個詞已經在題庫裡了")
    if done is None:
        raise HTTPException(404, "找不到這個詞")
    await broadcast()
    return {"ok": True}


@admin_router.delete("/words/{word_id}")
async def delete_word(word_id: int):
    await get_pool().execute("DELETE FROM eos_dg_words WHERE id = $1", word_id)
    await broadcast()
    return {"ok": True}


class ImportIn(BaseModel):
    text: str = Field(max_length=100_000)
    category: str = Field(default="", max_length=40)


@admin_router.post("/words-import")
async def import_words(body: ImportIn):
    """One word per line; aliases after commas: 長頸鹿, 麒麟鹿"""
    added = skipped = 0
    async with get_pool().acquire() as conn, conn.transaction():
        for line in body.text.splitlines():
            parts = [p.strip() for p in re.split(r"[,，、;；]", line) if p.strip()]
            if not parts:
                continue
            word = " ".join(parts[0].split())[:60]
            wid = await conn.fetchval(
                """INSERT INTO eos_dg_words (word, aliases, category) VALUES ($1, $2, $3)
                   ON CONFLICT ((lower(word))) DO NOTHING RETURNING id""",
                word, clean_aliases(word, parts[1:]), body.category.strip(),
            )
            if wid is None:
                skipped += 1
            else:
                added += 1
    await broadcast()
    return {"added": added, "skipped": skipped}


@admin_router.get("/random")
async def random_word(category: str = "", unused: bool = False, exclude: int | None = None):
    where, args = [], []
    if category:
        args.append(category)
        where.append(f"w.category = ${len(args)}")
    if unused:
        where.append("NOT EXISTS (SELECT 1 FROM eos_dg_questions q WHERE q.word_id = w.id)")
    if exclude is not None:
        args.append(exclude)
        where.append(f"w.id <> ${len(args)}")
    sql = _WORDS_SQL + (" WHERE " + " AND ".join(where) if where else "") + " ORDER BY random() LIMIT 1"
    row = await get_pool().fetchrow(sql, *args)
    if row is None:
        raise HTTPException(404, "沒有符合條件的詞")
    return {**dict(row), "aliases": list(row["aliases"])}


# ----------------------------------------------------------------- config
class ConfigIn(BaseModel):
    max_attempts: int = Field(ge=1, le=10)
    attempt_points: list[int] = Field(min_length=1, max_length=10)
    rank_bonus: list[int] = Field(default_factory=list, max_length=20)
    time_limit_sec: int = Field(ge=0, le=3600)
    auto_exact: bool
    auto_reveal: bool
    category_hint: bool = True


@admin_router.get("/config")
async def get_config():
    return await game.config()


@admin_router.put("/config")
async def put_config(body: ConfigIn):
    await get_pool().execute(
        """UPDATE eos_dg_config SET max_attempts = $1, attempt_points = $2, rank_bonus = $3,
               time_limit_sec = $4, auto_exact = $5, auto_reveal = $6, category_hint = $7 WHERE id = 1""",
        body.max_attempts, body.attempt_points, body.rank_bonus, body.time_limit_sec,
        body.auto_exact, body.auto_reveal, body.category_hint,
    )
    game.invalidate_config()
    await broadcast()
    return {"ok": True}


# -------------------------------------------------------------- questions
class QuestionIn(BaseModel):
    word_id: int | None = None
    word: str | None = Field(default=None, max_length=60)
    aliases: list[str] = Field(default_factory=list, max_length=20)


class GuesserIn(BaseModel):
    team_id: int
    player_id: int | None = None


class JudgeIn(BaseModel):
    guess_id: int
    correct: bool


class TeamIn(BaseModel):
    team_id: int


class DqIn(BaseModel):
    team_id: int
    dq: bool


async def _run(coro):
    try:
        return await coro
    except GameError as e:
        raise _http(e)


@admin_router.post("/question")
async def new_question(body: QuestionIn):
    if body.word_id is None and not (body.word or "").strip():
        raise HTTPException(400, "請選擇或輸入題目")
    return {"id": await _run(game.new_question(body.word_id, body.word, body.aliases))}


@admin_router.post("/start")
async def start():
    return await _run(game.start())


@admin_router.post("/reveal")
async def reveal():
    await _run(game.reveal())
    return {"ok": True}


@admin_router.post("/delete-question")
async def delete_question():
    await _run(game.delete_question())
    return {"ok": True}


@admin_router.post("/guesser")
async def set_guesser(body: GuesserIn):
    await _run(game.set_guesser(body.team_id, body.player_id))
    return {"ok": True}


@admin_router.post("/judge")
async def judge(body: JudgeIn):
    await _run(game.judge(body.guess_id, body.correct))
    return {"ok": True}


@admin_router.post("/undo")
async def undo(body: TeamIn):
    await _run(game.undo_last(body.team_id))
    return {"ok": True}


@admin_router.post("/dq")
async def dq(body: DqIn):
    await _run(game.set_dq(body.team_id, body.dq))
    return {"ok": True}


@admin_router.post("/host-correct")
async def host_correct(body: TeamIn):
    await _run(game.host_correct(body.team_id))
    return {"ok": True}
