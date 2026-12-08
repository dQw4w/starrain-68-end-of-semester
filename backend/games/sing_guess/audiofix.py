"""Turn YouTube's fragmented ("DASH") m4a files into ordinary m4a files.

yt-dlp downloads YouTube's audio stream as-is: a fragmented MP4 (a header
that already states the full length, followed by many moof/mdat fragments).
Chrome plays it fine, but Apple's decoder (Safari, iPhone/iPad, QuickTime)
adds the fragments to the header's length and reports the song as twice as
long, which shows up as minutes of silence after the song ends.

The fix is a lossless remux (`ffmpeg -c copy`), with no re-encoding. With
ffmpeg installed, yt-dlp already does this itself, and `normalize()` covers
uploaded files. `repair_existing()` fixes files stored before ffmpeg was
there; it runs once in the background after startup.
"""
import asyncio
import shutil
import struct
import subprocess
import tempfile
from pathlib import Path

from loguru import logger

from core.state import broadcast
from db import get_pool
from storage import storage

FFMPEG = shutil.which("ffmpeg")


def is_fragmented_mp4(data: bytes) -> bool:
    """True if the file's top-level boxes include a movie fragment (moof)."""
    off, n = 0, len(data)
    while off + 8 <= n:
        size, kind = struct.unpack(">I4s", data[off:off + 8])
        if kind == b"moof":
            return True
        if size == 1 and off + 16 <= n:  # 64-bit size
            size = struct.unpack(">Q", data[off + 8:off + 16])[0]
        elif size == 0:  # box runs to the end of the file
            return False
        if size < 8:
            return False  # not an MP4 box structure
        off += size
    return False


def _remux(data: bytes) -> bytes:
    with tempfile.TemporaryDirectory() as tmp:
        src, dst = Path(tmp) / "in.m4a", Path(tmp) / "out.m4a"
        src.write_bytes(data)
        subprocess.run(
            [FFMPEG, "-v", "error", "-nostdin", "-y", "-i", str(src), "-map", "0:a", "-c", "copy",
             "-movflags", "+faststart", "-f", "mp4", str(dst)],
            check=True, capture_output=True, timeout=120,
        )
        out = dst.read_bytes()
        if not out:
            raise RuntimeError("ffmpeg produced an empty file")
        return out


async def normalize(data: bytes) -> bytes:
    """The same audio as a non-fragmented MP4 if it is a fragmented one (and
    ffmpeg is available); otherwise the input unchanged."""
    if not FFMPEG or not is_fragmented_mp4(data):
        return data
    try:
        return await asyncio.to_thread(_remux, data)
    except Exception as e:
        detail = getattr(e, "stderr", b"") or b""
        logger.warning("m4a remux failed, keeping the original: {} {}", e, detail[:300])
        return data


RETRY_SEC = 60


async def repair_existing(game) -> None:
    """Remux every stored fragmented MP4. Each fixed file gets a new path
    (the old URL is cached by browsers forever), so the song row is pointed
    at it and the old file deleted. A song that is in an unfinished round is
    retried every minute, so the host's player isn't reloaded mid-song."""
    if not FFMPEG:
        logger.info("ffmpeg not installed: skipping the m4a repair")
        return
    rows = await get_pool().fetch(
        """SELECT id, audio_path FROM eos_sg_songs
           WHERE audio_path IS NOT NULL AND (audio_mime IN ('audio/mp4', 'video/mp4') OR audio_path LIKE '%.m4a')
           ORDER BY id"""
    )
    todo = [(r["id"], r["audio_path"]) for r in rows]
    while todo:
        later, fixed = [], 0
        for song_id, path in todo:
            try:
                result = await _repair_one(song_id, path)
            except Exception:
                logger.exception("m4a repair failed for song {}", song_id)
                continue
            if result == "busy":
                later.append((song_id, path))
            elif result == "fixed":
                fixed += 1
        if fixed:
            logger.info("m4a repair: fixed {} audio file(s)", fixed)
            game.invalidate_songs()
            await broadcast()
        todo = later
        if todo:
            logger.info("m4a repair: song(s) {} in an unfinished round, retrying in {}s", [t[0] for t in todo], RETRY_SEC)
            await asyncio.sleep(RETRY_SEC)


async def _repair_one(song_id: int, old_path: str) -> str:
    """'fixed', 'busy' (song is in an unfinished round) or 'skip'."""
    pool = get_pool()
    busy = await pool.fetchval(
        "SELECT 1 FROM eos_sg_rounds WHERE song_id = $1 AND status <> 'revealed' AND id = (SELECT max(id) FROM eos_sg_rounds)",
        song_id,
    )
    if busy:
        return "busy"
    data = await storage.read(old_path)
    if data is None or not is_fragmented_mp4(data):
        return "skip"
    new = await normalize(data)
    if new is data:
        return "skip"  # remux failed (logged)
    path = storage.new_path(f"songs/{song_id}", "audio.m4a")
    await storage.upload(path, new, "audio/mp4")
    swapped = await pool.fetchval(
        """UPDATE eos_sg_songs SET audio_path = $3, audio_mime = 'audio/mp4', updated_at = now()
           WHERE id = $1 AND audio_path = $2 RETURNING id""",
        song_id, old_path, path,
    )
    if swapped is None:  # replaced or deleted meanwhile
        await storage.delete(path)
        return "skip"
    await storage.delete(old_path)
    return "fixed"
