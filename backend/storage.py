"""Song-audio storage. Three backends (config.MEDIA_STORAGE):

- supabase: Supabase Storage over its REST API (no SDK). The bucket is
  private; the admin / display get short-lived signed URLs, cached so that
  building a state snapshot doesn't hit Supabase every time.
- db:   the eos_media table in DATABASE_URL. The default when Supabase Storage
  isn't configured, so a deploy needs only DATABASE_URL. Served by
  routers/media.py with HTTP range support.
- disk: MEDIA_DIR. Only for local dev (Render wipes it on every deploy).

db and disk files are both served at /media/<path>; reads check the table
first, then the disk (so files uploaded before db mode keep working).
"""
import time
import uuid
from urllib.parse import quote

import httpx
from loguru import logger

from config import MEDIA_DIR, MEDIA_STORAGE, SUPABASE_BUCKET, SUPABASE_SERVICE_KEY, SUPABASE_URL
from db import get_pool

SIGN_SECONDS = 6 * 3600
_REUSE_SECONDS = 4 * 3600


class Storage:
    def __init__(self) -> None:
        configured = bool(SUPABASE_URL and SUPABASE_SERVICE_KEY)
        mode = MEDIA_STORAGE or ("supabase" if configured else "db")
        if mode not in ("supabase", "db", "disk") or (mode == "supabase" and not configured):
            mode = "db"
        self.mode = mode
        self.remote = mode == "supabase"
        self._client: httpx.AsyncClient | None = None
        self._signed: dict[str, tuple[str, float]] = {}

    # -- helpers -----------------------------------------------------------
    @property
    def client(self) -> httpx.AsyncClient:
        if self._client is None:
            headers = {"apikey": SUPABASE_SERVICE_KEY}
            # Legacy service_role keys are JWTs and go in Authorization too;
            # new-style sb_secret_ keys only go in `apikey`.
            if SUPABASE_SERVICE_KEY.startswith("eyJ"):
                headers["Authorization"] = f"Bearer {SUPABASE_SERVICE_KEY}"
            self._client = httpx.AsyncClient(
                base_url=f"{SUPABASE_URL}/storage/v1", headers=headers, timeout=60
            )
        return self._client

    @staticmethod
    def new_path(prefix: str, filename: str) -> str:
        ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else "bin"
        ext = "".join(c for c in ext if c.isalnum())[:8] or "bin"
        return f"{prefix}/{uuid.uuid4().hex}.{ext}"

    # -- lifecycle ---------------------------------------------------------
    async def init(self) -> None:
        if SUPABASE_URL and not SUPABASE_URL.startswith("https://"):
            logger.error(
                "SUPABASE_URL must be the project's https URL (https://<ref>.supabase.co), "
                "not a database connection string — that one belongs in DATABASE_URL"
            )
        if SUPABASE_URL and not SUPABASE_SERVICE_KEY:
            logger.warning("SUPABASE_URL is set but SUPABASE_SERVICE_KEY is empty — not using Supabase Storage")
        if self.mode == "db":
            logger.info("Storing uploaded audio in the database (eos_media)")
            return
        if self.mode == "disk":
            MEDIA_DIR.mkdir(parents=True, exist_ok=True)
            logger.warning("Storing uploads on local disk at {} (NOT persistent on Render)", MEDIA_DIR)
            return
        logger.info("Storing uploaded audio in Supabase Storage bucket {}", SUPABASE_BUCKET)
        try:
            r = await self.client.post(
                "/bucket", json={"id": SUPABASE_BUCKET, "name": SUPABASE_BUCKET, "public": False}
            )
            if r.status_code < 300:
                logger.info("Created Supabase bucket {}", SUPABASE_BUCKET)
            elif "already exists" in r.text.lower() or r.status_code == 409:
                pass
            else:
                logger.warning("Bucket create returned {}: {}", r.status_code, r.text[:200])
        except Exception:
            logger.exception("Could not reach Supabase Storage")

    async def close(self) -> None:
        if self._client is not None:
            await self._client.aclose()

    # -- operations --------------------------------------------------------
    async def upload(self, path: str, data: bytes, content_type: str) -> None:
        if self.mode == "db":
            await get_pool().execute(
                """INSERT INTO eos_media (path, mime, size, data) VALUES ($1, $2, $3, $4)
                   ON CONFLICT (path) DO UPDATE SET mime = $2, size = $3, data = $4""",
                path, content_type or "application/octet-stream", len(data), data,
            )
            return
        if self.mode == "disk":
            dest = MEDIA_DIR / path
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(data)
            return
        r = await self.client.post(
            f"/object/{SUPABASE_BUCKET}/{quote(path)}",
            content=data,
            headers={"Content-Type": content_type or "application/octet-stream", "x-upsert": "true"},
        )
        if r.status_code >= 300:
            raise RuntimeError(f"Supabase upload failed ({r.status_code}): {r.text[:300]}")

    async def read(self, path: str) -> bytes | None:
        """The stored file's bytes, or None if it isn't there."""
        if not self.remote:
            data = await get_pool().fetchval("SELECT data FROM eos_media WHERE path = $1", path)
            if data is not None:
                return bytes(data)
            file = MEDIA_DIR / path
            return file.read_bytes() if file.is_file() else None
        r = await self.client.get(f"/object/{SUPABASE_BUCKET}/{quote(path)}")
        if r.status_code == 404 or r.status_code == 400:
            return None
        r.raise_for_status()
        return r.content

    async def delete(self, path: str) -> None:
        self._signed.pop(path, None)
        try:
            if not self.remote:
                # Either place: files may predate the current mode.
                await get_pool().execute("DELETE FROM eos_media WHERE path = $1", path)
                (MEDIA_DIR / path).unlink(missing_ok=True)
                return
            await self.client.request(
                "DELETE", f"/object/{SUPABASE_BUCKET}", json={"prefixes": [path]}
            )
        except Exception:
            logger.exception("delete {} failed", path)

    async def url(self, path: str | None) -> str | None:
        if not path:
            return None
        if not self.remote:
            return f"/media/{quote(path)}"
        cached = self._signed.get(path)
        if cached and time.monotonic() - cached[1] < _REUSE_SECONDS:
            return cached[0]
        try:
            r = await self.client.post(
                f"/object/sign/{SUPABASE_BUCKET}/{quote(path)}", json={"expiresIn": SIGN_SECONDS}
            )
            r.raise_for_status()
            signed = r.json().get("signedURL") or r.json().get("signedUrl")
            full = f"{SUPABASE_URL}/storage/v1{signed}"
            self._signed[path] = (full, time.monotonic())
            return full
        except Exception:
            logger.exception("signing {} failed", path)
            return None


storage = Storage()
