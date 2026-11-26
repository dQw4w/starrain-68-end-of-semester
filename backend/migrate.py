from pathlib import Path

from loguru import logger

from db import get_pool
from games import GAMES

_SCHEMA_PATH = Path(__file__).parent / "schema.sql"


async def run_migrations() -> None:
    pool = get_pool()
    async with pool.acquire() as conn:
        await conn.execute(_SCHEMA_PATH.read_text())
        await conn.execute("DELETE FROM eos_admin_sessions WHERE expires_at < now()")
        for game in GAMES.values():
            await game.migrate(conn)
        # Supabase serves every table in `public` over its auto-generated REST
        # API to anyone with the project's anon key. RLS with no policies
        # closes that; this app connects as the table owner, which bypasses
        # RLS, so it is unaffected.
        await conn.execute(
            """DO $$
            DECLARE t text;
            BEGIN
                FOR t IN SELECT tablename FROM pg_tables
                         WHERE schemaname = current_schema() AND tablename LIKE 'eos\\_%' LOOP
                    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
                END LOOP;
            END $$"""
        )
    logger.info("Schema migration complete ({} game module(s)).", len(GAMES))
