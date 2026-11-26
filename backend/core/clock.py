import time


def now_ms() -> int:
    """Server wall-clock in epoch milliseconds — the single time base every
    client syncs its own clock against (see frontend/src/lib/clock.ts)."""
    return time.time_ns() // 1_000_000
