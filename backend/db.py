import json

import asyncpg
from loguru import logger

from config import DATABASE_URL

_pool: asyncpg.Pool | None = None


async def _init_conn(conn: asyncpg.Connection) -> None:
    for typ in ("json", "jsonb"):
        await conn.set_type_codec(typ, encoder=json.dumps, decoder=json.loads, schema="pg_catalog")


async def _no_reset(conn: asyncpg.Connection) -> None:
    # asyncpg's default reset (advisory unlock, CLOSE ALL, UNLISTEN, RESET ALL)
    # costs a network round trip every time a connection goes back to the
    # pool. This app uses none of that session state, so skip it.
    return None


async def init_pool() -> asyncpg.Pool:
    global _pool
    logger.info("Connecting to Postgres...")
    # A transaction-mode pooler (Supabase "Transaction pooler", port 6543)
    # can't keep asyncpg's prepared statements, so the cache must be off there
    # — which costs an extra network round trip per query. Anywhere else
    # (session pooler on 5432, plain Postgres) keep it on: ~2x faster queries.
    tx_pooler = ":6543/" in DATABASE_URL or "pgbouncer=true" in DATABASE_URL
    # Snapshots run their queries concurrently, so keep enough connections
    # open and warm (opening one to a remote database takes several round
    # trips). Transaction-pooler client connections are cheap.
    _pool = await asyncpg.create_pool(
        DATABASE_URL, statement_cache_size=0 if tx_pooler else 100,
        min_size=6, max_size=20, max_inactive_connection_lifetime=0,
        init=_init_conn, reset=_no_reset,
    )
    return _pool


async def close_pool() -> None:
    global _pool
    if _pool is not None:
        await _pool.close()
        _pool = None


def get_pool() -> asyncpg.Pool:
    assert _pool is not None, "DB pool not initialized"
    return _pool
