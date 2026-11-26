"""Fetch a song's audio track from YouTube with yt-dlp (no ffmpeg needed:
it downloads YouTube's own m4a/webm audio stream as-is).

YouTube often blocks cloud-server IPs ("Sign in to confirm you're not a
bot"). If that happens on Render, set YTDLP_COOKIES to the contents of a
Netscape-format cookies.txt exported from a logged-in browser — or run the
download locally (the uploaded file lands in the same database either way).
"""
import asyncio
import os
import tempfile
from pathlib import Path

from config import MAX_UPLOAD_BYTES

MAX_DURATION_SEC = 15 * 60
# Downloads are slow and memory-hungry; don't let a "download all" stampede.
_slots = asyncio.Semaphore(2)

_MIME = {"m4a": "audio/mp4", "mp4": "audio/mp4", "webm": "audio/webm", "opus": "audio/ogg", "mp3": "audio/mpeg"}


class YtAudioError(Exception):
    pass


def _download(video_id: str) -> tuple[bytes, str, str]:
    import yt_dlp  # imported lazily: big module, only needed here

    with tempfile.TemporaryDirectory() as tmp:
        opts = {
            # m4a (AAC) plays everywhere incl. Safari; fall back to any audio.
            "format": "bestaudio[ext=m4a]/bestaudio",
            "outtmpl": str(Path(tmp) / "audio.%(ext)s"),
            "noplaylist": True,
            "quiet": True,
            "no_warnings": True,
            "noprogress": True,
            "max_filesize": MAX_UPLOAD_BYTES,
            "socket_timeout": 30,
        }
        # Either a path (e.g. a Render Secret File: /etc/secrets/cookies.txt)
        # or the cookies.txt contents themselves. Copied to the temp dir
        # because yt-dlp writes refreshed cookies back to the file.
        cookies = os.environ.get("YTDLP_COOKIES", "").strip()
        if cookies:
            if "\n" not in cookies and Path(cookies).is_file():
                cookies = Path(cookies).read_text()
            cookie_file = Path(tmp) / "cookies.txt"
            cookie_file.write_text(cookies.strip() + "\n")
            opts["cookiefile"] = str(cookie_file)
        try:
            with yt_dlp.YoutubeDL(opts) as ydl:
                info = ydl.extract_info(f"https://www.youtube.com/watch?v={video_id}", download=False)
                if (info.get("duration") or 0) > MAX_DURATION_SEC:
                    raise YtAudioError(f"影片太長（{int(info['duration'] // 60)} 分鐘，上限 {MAX_DURATION_SEC // 60} 分鐘）")
                ydl.process_info(info)
        except yt_dlp.utils.DownloadError as e:
            msg = str(e).removeprefix("ERROR: ")
            if "Sign in to confirm" in msg or "bot" in msg:
                msg = "YouTube 擋下了伺服器的下載（需要登入驗證）。可設定 YTDLP_COOKIES，或在本機下載後上傳。"
            raise YtAudioError(msg[:300]) from e
        files = [f for f in Path(tmp).glob("audio.*") if f.suffix not in (".part", ".ytdl")]
        if not files:
            raise YtAudioError("下載失敗（檔案可能超過大小上限）")
        f = files[0]
        ext = f.suffix.lstrip(".").lower()
        return f.read_bytes(), ext, _MIME.get(ext, "application/octet-stream")


async def fetch_youtube_audio(video_id: str) -> tuple[bytes, str, str]:
    """(data, extension, mime). Raises YtAudioError with a user-facing message."""
    async with _slots:
        return await asyncio.to_thread(_download, video_id)
