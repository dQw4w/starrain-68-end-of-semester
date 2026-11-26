import mimetypes
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from db import close_pool, get_pool, init_pool
from games import GAMES
from migrate import run_migrations
from routers import admin, media, public, realtime
from storage import storage

# The slim Docker image has no /etc/mime.types, so audio would be served as
# text/plain (Safari then refuses to play it).
for _ext, _type in {".m4a": "audio/mp4", ".mp3": "audio/mpeg", ".aac": "audio/aac", ".ogg": "audio/ogg",
                    ".opus": "audio/ogg", ".wav": "audio/wav", ".flac": "audio/flac", ".webm": "audio/webm"}.items():
    mimetypes.add_type(_type, _ext)


@asynccontextmanager
async def lifespan(app: FastAPI):
    await init_pool()
    await run_migrations()
    await storage.init()
    for g in GAMES.values():
        await g.startup()
    yield
    await storage.close()
    await close_pool()


app = FastAPI(title="End of Semester Games", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"],
)

app.include_router(public.router)
app.include_router(admin.router)
app.include_router(realtime.router)
app.include_router(media.router)
for _g in GAMES.values():
    if _g.admin_router is not None:
        app.include_router(_g.admin_router, prefix=f"/api/admin/games/{_g.key}")
    if _g.public_router is not None:
        app.include_router(_g.public_router, prefix=f"/api/games/{_g.key}")


@app.get("/health")
async def health():
    try:
        await get_pool().fetchval("SELECT 1")
        return {"ok": True}
    except Exception:
        return JSONResponse(status_code=503, content={"ok": False})


STATIC_DIR = Path(__file__).parent / "static"
if STATIC_DIR.exists():
    if (STATIC_DIR / "assets").exists():
        app.mount("/assets", StaticFiles(directory=STATIC_DIR / "assets"), name="assets")

    @app.get("/{full_path:path}")
    async def serve_spa(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(404)
        file_path = (STATIC_DIR / full_path).resolve()
        if file_path.is_file() and STATIC_DIR.resolve() in file_path.parents:
            return FileResponse(file_path)
        return FileResponse(STATIC_DIR / "index.html")
