"""Serves uploaded files at /media/<path> for the "db" and "disk" storage
backends (Supabase Storage files are fetched from Supabase via signed URLs).

Supports HTTP Range requests: <audio> elements use them to seek (the admin
jumps to the song's start time), and Safari won't play media without them.
Paths contain a random UUID and never change, so responses are cacheable
forever — the browser fetches each song from the database only once.
"""
import re

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import FileResponse

from config import MEDIA_DIR
from db import get_pool

router = APIRouter()

_CACHE = "public, max-age=31536000, immutable"
_RANGE = re.compile(r"^bytes=(\d*)-(\d*)$")


def _parse_range(header: str | None, size: int) -> tuple[int, int] | None:
    """(start, end) inclusive, or None for the whole file. Raises 416 if unsatisfiable."""
    if not header:
        return None
    m = _RANGE.match(header.strip())
    if not m or (not m.group(1) and not m.group(2)):
        return None  # multi-range / malformed: just send everything
    if m.group(1):
        start = int(m.group(1))
        end = min(int(m.group(2)), size - 1) if m.group(2) else size - 1
    else:  # suffix: last N bytes
        start, end = max(size - int(m.group(2)), 0), size - 1
    if start >= size or start > end:
        raise HTTPException(416, headers={"Content-Range": f"bytes */{size}"})
    return start, end


@router.api_route("/media/{path:path}", methods=["GET", "HEAD"])
async def media(path: str, request: Request):
    row = await get_pool().fetchrow("SELECT mime, size FROM eos_media WHERE path = $1", path)
    if row is None:
        # Disk fallback (local dev, or files uploaded before db mode).
        file = (MEDIA_DIR / path).resolve()
        if MEDIA_DIR.resolve() in file.parents and file.is_file():
            return FileResponse(file, headers={"Cache-Control": _CACHE})
        raise HTTPException(404)

    size = row["size"]
    rng = _parse_range(request.headers.get("range"), size)
    start, end = rng or (0, size - 1)
    headers = {"Accept-Ranges": "bytes", "Cache-Control": _CACHE, "Content-Length": str(end - start + 1)}
    if rng:
        headers["Content-Range"] = f"bytes {start}-{end}/{size}"
    status = 206 if rng else 200
    if request.method == "HEAD":
        return Response(status_code=status, headers=headers, media_type=row["mime"])
    data = await get_pool().fetchval(
        "SELECT substring(data FROM $2 FOR $3) FROM eos_media WHERE path = $1", path, start + 1, end - start + 1
    )
    return Response(content=bytes(data), status_code=status, headers=headers, media_type=row["mime"])
