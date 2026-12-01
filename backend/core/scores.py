"""The shared scoreboard. Games award points only through award()."""
import asyncio

import asyncpg

from db import get_pool


async def award(
    team_id: int, game_key: str, points: int, reason: str,
    ref: str | None = None, note: str = "", conn: asyncpg.Connection | None = None,
) -> None:
    db = conn or get_pool()
    await db.execute(
        "INSERT INTO eos_score_events (team_id, game_key, ref, points, reason, note) VALUES ($1,$2,$3,$4,$5,$6)",
        team_id, game_key, ref, points, reason, note,
    )


async def retract(game_key: str, ref: str, conn: asyncpg.Connection | None = None) -> None:
    db = conn or get_pool()
    await db.execute("DELETE FROM eos_score_events WHERE game_key = $1 AND ref = $2", game_key, ref)


async def clear_game(game_key: str, conn: asyncpg.Connection | None = None) -> None:
    """A game's own points. Manual adjustments filed under it are kept."""
    db = conn or get_pool()
    await db.execute("DELETE FROM eos_score_events WHERE game_key = $1 AND reason <> 'manual'", game_key)


async def clear_manual(conn: asyncpg.Connection | None = None) -> None:
    """Every manual adjustment, whichever game it was filed under."""
    db = conn or get_pool()
    await db.execute("DELETE FROM eos_score_events WHERE reason = 'manual'")


async def team_scores() -> list[dict]:
    pool = get_pool()
    teams, sums = await asyncio.gather(
        pool.fetch(
            """SELECT t.id, t.name, t.color, t.sort_order,
                      (SELECT count(*) FROM eos_players p WHERE p.team_id = t.id)::int AS player_count
               FROM eos_teams t ORDER BY t.sort_order, t.id"""
        ),
        pool.fetch(
            "SELECT team_id, game_key, sum(points)::int AS pts FROM eos_score_events GROUP BY team_id, game_key"
        ),
    )
    by_team: dict[int, dict[str, int]] = {}
    for s in sums:
        by_team.setdefault(s["team_id"], {})[s["game_key"]] = s["pts"]
    out = []
    for t in teams:
        breakdown = by_team.get(t["id"], {})
        out.append({**dict(t), "score": sum(breakdown.values()), "scores_by_game": breakdown})
    return out
