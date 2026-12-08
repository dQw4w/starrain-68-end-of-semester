"""你唱我猜 admin API — mounted at /api/admin/games/sing_guess."""
from typing import Literal

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from pydantic import BaseModel, Field

from auth import require_admin
from config import MAX_UPLOAD_BYTES
from core.state import broadcast
from db import get_pool
from games.sing_guess.engine import GameError, game, parse_youtube_id
from games.sing_guess.audiofix import normalize
from games.sing_guess.ytaudio import YtAudioError, fetch_youtube_audio
from storage import storage

admin_router = APIRouter(dependencies=[Depends(require_admin)])


def _http(e: GameError) -> HTTPException:
    return HTTPException(status_code=e.status, detail=e.message)


# ------------------------------------------------------------------ songs
class SongIn(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    artist: str = Field(default="", max_length=200)
    language: str = Field(default="", max_length=40)
    difficulty: int = Field(default=3, ge=1, le=5)
    youtube: str | None = None  # URL or 11-char id
    # 起始時間 for both YouTube and the audio file (audio_start_sec, if sent
    # by an old client or an old export, is ignored).
    video_start_sec: float = Field(default=0, ge=0)
    # 公布答案時開始播放的秒數; None = same as the guessing start point.
    reveal_start_sec: float | None = Field(default=None, ge=0)
    cover_url: str | None = None
    notes: str = ""


def _song_values(body: SongIn) -> tuple:
    yid = parse_youtube_id(body.youtube)
    if body.youtube and body.youtube.strip() and not yid:
        raise HTTPException(400, "無法辨識 YouTube 連結")
    return (
        body.title.strip(), body.artist.strip(), body.language.strip(), body.difficulty, yid,
        body.video_start_sec, body.video_start_sec, (body.cover_url or "").strip() or None, body.notes,
        body.reveal_start_sec,
    )


_SONG_LIST_SQL = """
    SELECT s.id, s.title, s.artist, s.language, s.difficulty, s.youtube_id, s.video_start_sec,
           s.audio_path IS NOT NULL AS has_audio, s.reveal_start_sec, s.cover_url, s.notes,
           (SELECT count(*) FROM eos_sg_rounds r WHERE r.song_id = s.id)::int AS times_played
    FROM eos_sg_songs s
"""


@admin_router.get("/songs")
async def list_songs():
    rows = await get_pool().fetch(_SONG_LIST_SQL + " ORDER BY s.language, s.difficulty, s.title")
    return [dict(r) for r in rows]


@admin_router.post("/songs")
async def create_song(body: SongIn):
    song_id = await get_pool().fetchval(
        """INSERT INTO eos_sg_songs (title, artist, language, difficulty, youtube_id, video_start_sec,
               audio_start_sec, cover_url, notes, reveal_start_sec)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id""",
        *_song_values(body),
    )
    game.invalidate_songs()
    await broadcast()
    return {"id": song_id}


@admin_router.put("/songs/{song_id}")
async def update_song(song_id: int, body: SongIn):
    result = await get_pool().execute(
        """UPDATE eos_sg_songs SET title=$2, artist=$3, language=$4, difficulty=$5, youtube_id=$6,
               video_start_sec=$7, audio_start_sec=$8, cover_url=$9, notes=$10, reveal_start_sec=$11, updated_at=now()
           WHERE id = $1""",
        song_id, *_song_values(body),
    )
    if result.endswith(" 0"):
        raise HTTPException(404, "找不到歌曲")
    game.invalidate_songs()
    await broadcast()
    return {"ok": True}


@admin_router.delete("/songs/{song_id}")
async def delete_song(song_id: int):
    path = await get_pool().fetchval("DELETE FROM eos_sg_songs WHERE id = $1 RETURNING audio_path", song_id)
    if path:
        await storage.delete(path)
    game.invalidate_songs()
    await broadcast()
    return {"ok": True}


@admin_router.post("/songs/{song_id}/audio")
async def upload_audio(song_id: int, file: UploadFile = File(...)):
    pool = get_pool()
    old = await pool.fetchrow("SELECT audio_path FROM eos_sg_songs WHERE id = $1", song_id)
    if old is None:
        raise HTTPException(404, "找不到歌曲")
    data = await file.read()
    if not data:
        raise HTTPException(400, "檔案是空的")
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, f"檔案太大（上限 {MAX_UPLOAD_BYTES // 1024 // 1024} MB）")
    ctype = file.content_type or "audio/mpeg"
    if not (ctype.startswith("audio/") or ctype.startswith("video/") or ctype == "application/octet-stream"):
        raise HTTPException(400, "請上傳音訊檔（mp3 / m4a / ogg / wav…）")
    return await _store_audio(song_id, data, file.filename or "audio.mp3", ctype, old["audio_path"])


async def _store_audio(song_id: int, data: bytes, filename: str, ctype: str, old_path: str | None) -> dict:
    # Fragmented m4a (YouTube's format) plays twice as long on Apple devices.
    fixed = await normalize(data)
    if fixed is not data:
        data, ctype, filename = fixed, "audio/mp4", "audio.m4a"
    path = storage.new_path(f"songs/{song_id}", filename)
    try:
        await storage.upload(path, data, ctype)
    except Exception as e:
        raise HTTPException(502, f"上傳失敗：{e}")
    await get_pool().execute(
        "UPDATE eos_sg_songs SET audio_path = $2, audio_mime = $3, updated_at = now() WHERE id = $1",
        song_id, path, ctype,
    )
    if old_path:
        await storage.delete(old_path)
    game.invalidate_songs()
    await broadcast()
    return {"ok": True, "audio_url": await storage.url(path), "size": len(data)}


@admin_router.post("/songs/{song_id}/audio-from-youtube")
async def audio_from_youtube(song_id: int):
    """Download the song's YouTube audio with yt-dlp and store it as the song's audio file."""
    row = await get_pool().fetchrow("SELECT youtube_id, audio_path FROM eos_sg_songs WHERE id = $1", song_id)
    if row is None:
        raise HTTPException(404, "找不到歌曲")
    if not row["youtube_id"]:
        raise HTTPException(400, "這首歌沒有 YouTube 連結")
    try:
        data, ext, mime = await fetch_youtube_audio(row["youtube_id"])
    except YtAudioError as e:
        raise HTTPException(502, f"YouTube 下載失敗：{e}")
    return await _store_audio(song_id, data, f"audio.{ext}", mime, row["audio_path"])


@admin_router.delete("/songs/{song_id}/audio")
async def delete_audio(song_id: int):
    path = await get_pool().fetchval(
        """UPDATE eos_sg_songs s SET audio_path = NULL, audio_mime = NULL, updated_at = now()
           FROM (SELECT id, audio_path FROM eos_sg_songs WHERE id = $1) old
           WHERE s.id = old.id RETURNING old.audio_path""",
        song_id,
    )
    if path:
        await storage.delete(path)
    game.invalidate_songs()
    await broadcast()
    return {"ok": True}


@admin_router.get("/songs/{song_id}")
async def get_song(song_id: int):
    row = await get_pool().fetchrow("SELECT * FROM eos_sg_songs WHERE id = $1", song_id)
    if row is None:
        raise HTTPException(404, "找不到歌曲")
    return await game.song_payload(row)


@admin_router.get("/random")
async def random_song(languages: str = "", difficulties: str = "", unplayed: bool = True, exclude: int | None = None):
    clauses, args = [], []
    langs = [x for x in languages.split(",") if x]
    diffs = [int(x) for x in difficulties.split(",") if x.strip().isdigit()]
    if langs:
        args.append(langs)
        clauses.append(f"s.language = ANY(${len(args)}::text[])")
    if diffs:
        args.append(diffs)
        clauses.append(f"s.difficulty = ANY(${len(args)}::int[])")
    if unplayed:
        clauses.append("NOT EXISTS (SELECT 1 FROM eos_sg_rounds r WHERE r.song_id = s.id)")
    if exclude is not None:
        args.append(exclude)
        clauses.append(f"s.id <> ${len(args)}")
    where = (" WHERE " + " AND ".join(clauses)) if clauses else ""
    row = await get_pool().fetchrow(_SONG_LIST_SQL + where + " ORDER BY random() LIMIT 1", *args)
    if row is None:
        raise HTTPException(404, "沒有符合條件的歌曲")
    return dict(row)


class ImportSong(SongIn):
    youtube_id: str | None = None


@admin_router.get("/songs-export")
async def export_songs():
    """Library backup (metadata only — audio files stay in storage)."""
    rows = await get_pool().fetch(
        """SELECT title, artist, language, difficulty, youtube_id, video_start_sec,
                  reveal_start_sec, cover_url, notes FROM eos_sg_songs ORDER BY id"""
    )
    return [dict(r) for r in rows]


@admin_router.post("/songs-import")
async def import_songs(songs: list[ImportSong]):
    async with get_pool().acquire() as conn, conn.transaction():
        for s in songs:
            if not s.youtube and s.youtube_id:
                s.youtube = s.youtube_id
            await conn.execute(
                """INSERT INTO eos_sg_songs (title, artist, language, difficulty, youtube_id, video_start_sec,
                       audio_start_sec, cover_url, notes, reveal_start_sec)
                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)""",
                *_song_values(s),
            )
    game.invalidate_songs()
    await broadcast()
    return {"imported": len(songs)}


# ----------------------------------------------------------------- config
class ConfigIn(BaseModel):
    scoring_mode: Literal["flat", "difficulty"]
    flat_points: int = Field(ge=0, le=10000)
    difficulty_points: dict[str, int]
    singer_bonus: int = Field(ge=0, le=10000)
    max_attempts: int = Field(ge=1, le=10)
    wrong_cooldown_sec: int = Field(ge=0, le=600)
    reveal_media: Literal["youtube", "cover"]
    auto_pause_on_buzz: bool
    singer_mode: Literal["team", "rotate"] = "team"
    language_hint: bool = True


@admin_router.get("/config")
async def get_config():
    return await game.config()


@admin_router.put("/config")
async def put_config(body: ConfigIn):
    dp = {str(k): int(body.difficulty_points.get(str(k), 0)) for k in range(1, 6)}
    # The singer's team gets the bonus whenever anyone answers right, so it
    # must stay below what the answering team gets.
    lowest = body.flat_points if body.scoring_mode == "flat" else min(dp.values())
    if body.singer_bonus and body.singer_bonus >= lowest:
        raise HTTPException(400, f"演唱加分必須比答對分數少（目前最低的答對分數是 {lowest}）")
    await get_pool().execute(
        """UPDATE eos_sg_config SET scoring_mode=$1, flat_points=$2, difficulty_points=$3, singer_bonus=$4,
               max_attempts=$5, reveal_media=$6, auto_pause_on_buzz=$7, singer_mode=$8, wrong_cooldown_sec=$9,
               language_hint=$10 WHERE id = 1""",
        body.scoring_mode, body.flat_points, dp, body.singer_bonus,
        body.max_attempts, body.reveal_media, body.auto_pause_on_buzz, body.singer_mode, body.wrong_cooldown_sec,
        body.language_hint,
    )
    game.invalidate_config()
    game.invalidate_songs()
    await broadcast()
    return {"ok": True}


# ------------------------------------------------------------------ round
class NewRoundIn(BaseModel):
    song_id: int
    singer_team_id: int | None = None
    singer_player_id: int | None = None


class JudgeIn(BaseModel):
    correct: bool


class SingerIn(BaseModel):
    team_id: int | None = None
    player_id: int | None = None
    auto: bool = False  # player_id None + auto: next singer of the team in rotation


async def _run(coro):
    try:
        return await coro
    except GameError as e:
        raise _http(e)


@admin_router.post("/round")
async def new_round(body: NewRoundIn):
    await _run(game.new_round(body.song_id, body.singer_team_id, body.singer_player_id))
    return {"ok": True}


@admin_router.post("/start")
async def start():
    return {"opens_at_ms": await _run(game.start())}


@admin_router.post("/judge")
async def judge(body: JudgeIn):
    return await _run(game.judge(body.correct))


@admin_router.post("/undo")
async def undo():
    await _run(game.undo())
    return {"ok": True}


@admin_router.post("/reveal")
async def reveal():
    await _run(game.reveal())
    return {"ok": True}


@admin_router.post("/singer-cheat")
async def singer_cheat():
    await _run(game.singer_cheat())
    return {"ok": True}


@admin_router.post("/delete-round")
async def delete_round():
    await _run(game.delete_round())
    return {"ok": True}


@admin_router.post("/singer")
async def set_singer(body: SingerIn):
    await _run(game.set_singer(body.team_id, body.player_id, body.auto))
    return {"ok": True}
