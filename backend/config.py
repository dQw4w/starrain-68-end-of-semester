import os
from pathlib import Path

from dotenv import load_dotenv

load_dotenv()

DATABASE_URL: str = os.environ["DATABASE_URL"]

# Admin PIN — read live on every login, never stored in the DB.
ADMIN_PIN: str = os.environ.get("ADMIN_PIN", "0000")
SESSION_TTL_HOURS: int = int(os.environ.get("SESSION_TTL_HOURS", "24"))

# Base URL phones should open (QR code on the display). Optional: the admin can
# also set it in 總覽, and without either the display's own address is used.
PUBLIC_URL: str = os.environ.get("PUBLIC_URL", "").rstrip("/")

# Supabase Storage (song audio). Empty SUPABASE_URL => local-disk fallback.
SUPABASE_URL: str = os.environ.get("SUPABASE_URL", "").rstrip("/")
SUPABASE_SERVICE_KEY: str = os.environ.get("SUPABASE_SERVICE_KEY", "")
SUPABASE_BUCKET: str = os.environ.get("SUPABASE_BUCKET", "eos-songs")
# Where uploaded audio goes: "supabase" (Storage API, needs URL + key), "db"
# (a table in DATABASE_URL — needs nothing else) or "disk" (MEDIA_DIR; lost on
# every Render deploy). Empty = supabase if configured, else db.
MEDIA_STORAGE: str = os.environ.get("MEDIA_STORAGE", "").strip().lower()
MEDIA_DIR: Path = Path(os.environ.get("MEDIA_DIR", str(Path(__file__).parent / "media")))
MAX_UPLOAD_BYTES: int = int(os.environ.get("MAX_UPLOAD_MB", "50")) * 1024 * 1024

# Fair-buzzer tuning, all in milliseconds (see core/buzzer.py).
# WINDOW: after the first buzz *arrives*, wait this long for slower
#   connections whose tap may have happened earlier.
# OPEN_DELAY: buzzing opens at (now + this) in server time, so every phone
#   unlocks at the same real moment regardless of when it got the message.
# MAX_SKEW: a client-reported tap time may be at most this far before its
#   arrival (bounds how much a bad/forged clock can gain).
BUZZ_WINDOW_MS: int = int(os.environ.get("BUZZ_WINDOW_MS", "400"))
BUZZ_OPEN_DELAY_MS: int = int(os.environ.get("BUZZ_OPEN_DELAY_MS", "1200"))
BUZZ_MAX_SKEW_MS: int = int(os.environ.get("BUZZ_MAX_SKEW_MS", "2000"))
