"""Reusable fair-buzzer primitives (any game with a 搶答 phase can use them).

Fairness model — the winner is decided by *when the player tapped*, measured
on one shared clock, not by when the tap happened to reach the server:

1. Every client continuously estimates its offset to the server clock with
   NTP-style ping/pong over the WebSocket (keeping the lowest-RTT sample, the
   most accurate one). See frontend/src/lib/clock.ts.
2. Buzzing opens at a scheduled server time `opens_at_ms` a little in the
   future, so every phone unlocks at the same real moment even though the
   "buzzing is open" message reaches each phone at a different time.
3. On tap, the phone sends the tap's DOM event timestamp converted to server
   time. Network delay after the tap doesn't change that number.
4. The server doesn't award the first *arriving* buzz. It waits a short
   window after the first arrival, collects everything, and picks the
   earliest tap time.
5. Client times are clamped into [arrival - MAX_SKEW, arrival], so a wrong
   or forged clock can gain at most MAX_SKEW, and can never claim a time
   after the server actually received it.
"""
from dataclasses import dataclass

from config import BUZZ_MAX_SKEW_MS

# A client whose clock estimate is slightly off may unlock a hair before
# opens_at in true server time; forgive that much before calling it early.
EARLY_TOLERANCE_MS = 150


@dataclass
class Buzz:
    player_id: int
    player_name: str
    team_id: int
    ts_ms: int  # normalized tap time, server clock
    arrival_ms: int


def normalize_buzz_ts(client_ts, arrival_ms: int, opens_at_ms: int | None) -> int | None:
    """Return the tap time to rank by, or None if the buzz came before
    buzzing opened."""
    opens = opens_at_ms or 0
    if arrival_ms < opens - EARLY_TOLERANCE_MS:
        return None
    try:
        ts = int(float(client_ts))
    except (TypeError, ValueError):
        ts = arrival_ms
    ts = max(arrival_ms - BUZZ_MAX_SKEW_MS, min(ts, arrival_ms))
    return max(ts, opens)


class BuzzCollector:
    """Holds the buzzes received during one collection window."""

    def __init__(self) -> None:
        self._buzzes: dict[int, Buzz] = {}

    def add(self, buzz: Buzz) -> tuple[bool, bool]:
        """Returns (added, was_first). Only a player's first tap counts."""
        if buzz.player_id in self._buzzes:
            return False, False
        first = not self._buzzes
        self._buzzes[buzz.player_id] = buzz
        return True, first

    def ranked(self) -> list[Buzz]:
        return sorted(self._buzzes.values(), key=lambda b: (b.ts_ms, b.arrival_ms))

    def clear(self) -> None:
        self._buzzes.clear()

    def __len__(self) -> int:
        return len(self._buzzes)
