"""Taking turns within a team (你畫我猜's guesser, 你唱我猜's singer)."""


def next_in_rotation(members: list[dict], last_id: int | None, online: set[int]) -> dict | None:
    """The member after last time's pick (join order, wrapping around),
    preferring someone whose phone is connected. members: [{"id", "name"}, ...]."""
    if not members:
        return None
    ids = [m["id"] for m in members]
    start = (ids.index(last_id) + 1) % len(ids) if last_id in ids else 0
    order = members[start:] + members[:start]
    return next((m for m in order if m["id"] in online), order[0])
