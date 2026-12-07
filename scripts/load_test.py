"""Load test for 你唱我猜 against a running deployment.

    BASE_URL=https://….onrender.com ADMIN_PIN=… .venv/bin/python scripts/load_test.py

What it does (and undoes):
  * 30 players join at once (10 per existing team), each opens a WebSocket
    like a phone does (ping burst for clock sync, then a ping every 4 s).
    One projector socket and one admin socket watch the broadcasts.
  * ROUNDS rounds: the host starts the song, ~every non-singer presses 搶答
    within ~80 ms of each other; first winner judged wrong, a second burst
    (that team is in cooldown), then judged right.
  * A reconnect storm: all 30 phones drop and reconnect at the same moment.
  * Cleanup (always, even on failure): the test rounds are deleted (their
    points retracted), the test players and the test song removed, and the
    active game set back to what it was.

Run it only when no real game is in progress: it switches the active game to
你唱我猜 and needs no unfinished question.
"""
import asyncio
import json
import os
import random
import sys
import time

import httpx
import websockets

BASE = os.environ.get("BASE_URL", "http://localhost:8000").rstrip("/")
WS = BASE.replace("http", "ws", 1) + "/ws"
SG = "/api/admin/games/sing_guess"
PER_TEAM = int(os.environ.get("PER_TEAM", "10"))
ROUNDS = int(os.environ.get("ROUNDS", "3"))
SPREAD_MS = int(os.environ.get("SPREAD_MS", "80"))  # how "simultaneous" the presses are
HOST_DELAY = float(os.environ.get("HOST_DELAY", "1.0"))  # s the host listens to the answer before 答對/答錯
PREFIX = "壓測"


def mono() -> float:
    return time.perf_counter() * 1000


def wall() -> int:
    return time.time_ns() // 1_000_000


def since(t, t0):
    return None if t is None else t - t0


def stats(xs):
    xs = sorted(x for x in xs if x is not None)
    if not xs:
        return "n/a"
    pct = lambda p: xs[min(len(xs) - 1, int(round(p / 100 * (len(xs) - 1))))]
    return f"n={len(xs):>3}  p50={pct(50):6.0f}  p95={pct(95):6.0f}  max={xs[-1]:6.0f} ms"


errors: list[str] = []


class Client:
    """One WebSocket (a phone, the projector or the admin page)."""

    def __init__(self, label, url, player=None):
        self.label, self.url, self.player = label, url, player
        self.ws = None
        self.offset = 0.0  # server_ms - wall_ms
        self.best_rtt = 1e9
        self.rtts: list[float] = []
        self.acks: asyncio.Queue = asyncio.Queue()
        self.seen: dict[tuple, float] = {}  # (round_id, status, opens_at) -> first mono time
        # (round_id, status, opens_at) -> (first, last) snapshot of that phase: the
        # instant patch must agree with the full rebuild that follows it.
        self.phase_snaps: dict[tuple, list] = {}
        self.snapshot = asyncio.Event()
        self.closed_unexpectedly = False
        self._tasks: list[asyncio.Task] = []

    async def connect(self):
        self.snapshot.clear()
        self.ws = await websockets.connect(self.url, max_size=2**23, open_timeout=15)
        self._tasks = [asyncio.create_task(self._reader()), asyncio.create_task(self._pinger())]

    async def close(self):
        for t in self._tasks:
            t.cancel()
        if self.ws:
            await self.ws.close()

    async def _pinger(self):
        try:
            for _ in range(8):
                await self.ws.send(json.dumps({"type": "ping", "t0": wall()}))
                await asyncio.sleep(0.12)
            while True:
                await asyncio.sleep(4)
                await self.ws.send(json.dumps({"type": "ping", "t0": wall()}))
        except Exception:
            pass

    async def _reader(self):
        try:
            async for raw in self.ws:
                t = mono()
                m = json.loads(raw)
                typ = m.get("type")
                if typ == "pong":
                    t1 = wall()
                    rtt = t1 - m["t0"]
                    self.rtts.append(rtt)
                    if rtt < self.best_rtt:
                        self.best_rtt = rtt
                        self.offset = m["server_ms"] - (m["t0"] + t1) / 2
                elif typ in ("buzz_ack", "singer_ack"):
                    await self.acks.put((t, m))
                elif typ in ("state", "admin_state"):
                    self.snapshot.set()
                    rnd = ((m["state"].get("game") or {}).get("round")) if m["state"].get("active_game") == "sing_guess" else None
                    if rnd:
                        key = (rnd["id"], rnd["status"], rnd.get("opens_at_ms"))
                        self.seen.setdefault(key, t)
                        snap = {"round": rnd, "scores": {x["id"]: x["score"] for x in m["state"]["teams"]}}
                        self.phase_snaps.setdefault(key, [snap, snap])[1] = snap
                elif typ in ("kicked", "auth_failed"):
                    errors.append(f"{self.label}: {typ}")
        except websockets.ConnectionClosed as e:
            if e.code not in (1000, 1001):
                self.closed_unexpectedly = True
                errors.append(f"{self.label}: socket closed {e.code} {e.reason}")
        except Exception as e:  # noqa: BLE001
            errors.append(f"{self.label}: reader {type(e).__name__}: {e}")

    def server_now(self) -> float:
        return wall() + self.offset

    def first_seen(self, round_id, status, opens_at=None):
        hits = [t for (rid, st, op), t in self.seen.items() if rid == round_id and st == status and (opens_at is None or op == opens_at)]
        return min(hits) if hits else None


async def main():
    pin = os.environ.get("ADMIN_PIN")
    if not pin:
        sys.exit("set ADMIN_PIN")
    http = httpx.AsyncClient(base_url=BASE, timeout=30)

    async def timed(method, path, **kw):
        t = mono()
        r = await http.request(method, path, **kw)
        return r, mono() - t

    r = await http.post("/api/admin/login", json={"pin": pin})
    if r.status_code != 200:
        sys.exit(f"admin login failed: {r.status_code}")
    token = r.json()["token"]
    H = {"Authorization": f"Bearer {token}"}

    before = (await http.get("/api/state")).json()
    teams = before["teams"]
    if len(teams) < 2:
        sys.exit("need at least 2 teams")
    print(f"target {BASE}  teams={[t['name'] for t in teams]}  active_game={before.get('active_game')}")

    created_players: list[dict] = []
    song_id = None
    round_ids: list[int] = []
    clients: list[Client] = []
    report: dict[str, list] = {k: [] for k in (
        "join", "connect", "rtt", "ack", "judging_fanout", "judge_http", "reopen_fanout",
        "reveal_fanout", "start_http", "start_fanout", "reconnect")}
    fairness = {"ok": 0, "bad": 0}
    reasons: dict[str, int] = {}

    try:
        # ---------------------------------------------------------- 1. join burst
        async def join(team, i):
            r, dt = await timed("POST", "/api/players", json={"name": f"{PREFIX}{team['name'][:1]}{i:02d}", "team_id": team["id"]})
            if r.status_code != 200:
                errors.append(f"join {team['name']} {i}: {r.status_code} {r.text[:120]}")
                return None
            report["join"].append(dt)
            d = r.json()
            p = {"id": d["player"]["id"], "token": d["token"], "team_id": team["id"], "name": d["player"]["name"]}
            created_players.append(p)
            return p

        players = [p for p in await asyncio.gather(*(join(t, i + 1) for t in teams[:3] for i in range(PER_TEAM))) if p]
        print(f"joined {len(players)} players")

        # ------------------------------------------------------- 2. connect burst
        phones = [Client(p["name"], f"{WS}?role=player&token={p['token']}", p) for p in players]
        display = Client("display", f"{WS}?role=display")
        admin = Client("admin", f"{WS}?role=admin&token={token}")
        clients = [*phones, display, admin]

        async def connect(c):
            t = mono()
            await c.connect()
            await asyncio.wait_for(c.snapshot.wait(), 15)
            report["connect"].append(mono() - t)

        await asyncio.gather(*(connect(c) for c in clients))
        await asyncio.sleep(2)  # clock-sync bursts
        for c in clients:
            report["rtt"].extend(c.rtts)
        print(f"connected {len(clients)} sockets")

        # ------------------------------------------------------------ 3. setup
        await http.put("/api/admin/event", json={"set_active_game": True, "active_game": "sing_guess"}, headers=H)
        song_id = (await http.post(f"{SG}/songs", json={"title": f"{PREFIX}歌曲（可刪）", "difficulty": 1}, headers=H)).json()["id"]
        cfg = (await http.get(f"{SG}/config", headers=H)).json()
        by_team = {t["id"]: [p for p in phones if p.player["team_id"] == t["id"]] for t in teams[:3]}

        async def burst(round_id, opens_at, pressers):
            """Everyone in pressers taps within SPREAD_MS of each other, just after buzzing opens."""
            target = opens_at + 250  # server time of the "simultaneous" press
            sent: dict[int, tuple[float, int]] = {}

            async def press(c: Client):
                await asyncio.sleep(max(0, (target + random.uniform(0, SPREAD_MS) - c.server_now()) / 1000))
                ts = int(c.server_now())
                t = mono()
                sent[c.player["id"]] = (t, ts)
                await c.ws.send(json.dumps({"type": "game", "game": "sing_guess", "action": "buzz", "round_id": round_id, "ts": ts}))
                try:
                    while True:
                        ta, m = await asyncio.wait_for(c.acks.get(), 8)
                        if m.get("type") == "buzz_ack" and m.get("round_id") == round_id:
                            break
                    report["ack"].append(ta - t)
                    reasons[m.get("reason")] = reasons.get(m.get("reason"), 0) + 1
                    return c, m
                except asyncio.TimeoutError:
                    errors.append(f"{c.label}: no buzz_ack within 8 s")
                    return c, None

            results = await asyncio.gather(*(press(c) for c in pressers))
            first_press = min(t for t, _ in sent.values())
            return results, sent, first_press

        async def wait_all_seen(round_id, status, opens_at=None, timeout=10):
            end = mono() + timeout * 1000
            while mono() < end:
                if all(c.first_seen(round_id, status, opens_at) for c in clients if not c.closed_unexpectedly):
                    return
                await asyncio.sleep(0.05)
            missing = [c.label for c in clients if not c.first_seen(round_id, status, opens_at)]
            errors.append(f"round {round_id}: {len(missing)} sockets never saw '{status}' ({missing[:5]}…)")

        # ------------------------------------------------------------ 4. rounds
        for n in range(ROUNDS):
            sing_team = teams[n % min(3, len(teams))]
            singer = by_team[sing_team["id"]][n % PER_TEAM]
            r = await http.post(f"{SG}/round", json={"song_id": song_id, "singer_team_id": sing_team["id"],
                                                      "singer_player_id": singer.player["id"]}, headers=H)
            if r.status_code != 200:
                raise RuntimeError(f"new round: {r.status_code} {r.text}")
            await asyncio.sleep(0.5)
            round_id = (await http.get("/api/state")).json()["game"]["round"]["id"]
            round_ids.append(round_id)

            r, dt = await timed("POST", f"{SG}/start", json={}, headers=H)
            t_start = mono() - dt
            report["start_http"].append(dt)
            opens_at = r.json()["opens_at_ms"]
            await wait_all_seen(round_id, "open", opens_at)
            report["start_fanout"].extend(since(c.first_seen(round_id, "open", opens_at), t_start) for c in clients)

            guessers = [c for c in phones if c is not singer]
            results, sent, first_press = await burst(round_id, opens_at, guessers)
            await wait_all_seen(round_id, "judging", opens_at)
            report["judging_fanout"].extend(since(c.first_seen(round_id, "judging", opens_at), first_press) for c in clients)

            # Who won vs who pressed first (by the ts each phone sent).
            # Screens get the winner instantly; the stored state follows shortly.
            for _ in range(60):
                st = (await http.get("/api/state")).json()["game"]["round"]
                if st.get("buzz"):
                    break
                await asyncio.sleep(0.1)
            winner_pid = st["buzz"]["player_id"]
            accepted = {c.player["id"] for c, m in results if m and m.get("accepted")}
            earliest = min(accepted, key=lambda pid: sent[pid][1])
            ok = sent[winner_pid][1] == sent[earliest][1]
            fairness["ok" if ok else "bad"] += 1
            if not ok:
                errors.append(f"round {round_id}: winner ts {sent[winner_pid][1]} but earliest ts {sent[earliest][1]}")
            winner_team = st["buzz"]["team_id"]
            print(f"round {n + 1}: {len(guessers)} pressed, {len(accepted)} accepted, winner {st['buzz']['player_name']}"
                  f" (buzz list {len(st.get('buzz_list') or [])})")

            # Wrong -> reopen; a second burst (winner's team is cooling down).
            await asyncio.sleep(HOST_DELAY)
            r, dt = await timed("POST", f"{SG}/judge", json={"correct": False}, headers=H)
            t_judge = mono() - dt
            report["judge_http"].append(dt)
            reopen_at = r.json().get("opens_at_ms")
            if reopen_at:
                await wait_all_seen(round_id, "open", reopen_at)
                report["reopen_fanout"].extend(since(c.first_seen(round_id, "open", reopen_at), t_judge) for c in clients)
                results2, _, _ = await burst(round_id, reopen_at, guessers)
                cooled = [m.get("reason") for c, m in results2 if m and c.player["team_id"] == winner_team]
                if cfg.get("wrong_cooldown_sec", 0) > 0 and any(x != "cooldown" for x in cooled):
                    errors.append(f"round {round_id}: wrong team not all in cooldown: {cooled}")
                await wait_all_seen(round_id, "judging", reopen_at)
                await asyncio.sleep(HOST_DELAY)
                r, dt = await timed("POST", f"{SG}/judge", json={"correct": True}, headers=H)
                t_judge = mono() - dt
                report["judge_http"].append(dt)
                await wait_all_seen(round_id, "revealed")
                report["reveal_fanout"].extend(since(c.first_seen(round_id, "revealed"), t_judge) for c in clients)

            # Leave no trace: delete the round (retracts its points).
            await http.post(f"{SG}/delete-round", headers=H)
            round_ids.remove(round_id)
            await asyncio.sleep(0.5)

        # --------------------------------------------------- 5. reconnect storm
        for c in phones:
            await c.close()
        await asyncio.sleep(0.5)
        t = mono()
        async def reconnect(c):
            t0 = mono()
            await c.connect()
            await asyncio.wait_for(c.snapshot.wait(), 15)
            report["reconnect"].append(mono() - t0)
        await asyncio.gather(*(reconnect(c) for c in phones))
        print(f"reconnect storm: all {len(phones)} back in {mono() - t:.0f} ms")
    finally:
        # ------------------------------------------------------------ cleanup
        for rid in round_ids:
            await http.post(f"{SG}/delete-round", headers=H)
        for c in clients:
            try:
                await c.close()
            except Exception:
                pass
        for p in created_players:
            await http.delete(f"/api/admin/players/{p['id']}", headers=H)
        if song_id:
            await http.delete(f"{SG}/songs/{song_id}", headers=H)
        await http.put("/api/admin/event", json={"set_active_game": True, "active_game": before.get("active_game")}, headers=H)
        after = (await http.get("/api/state")).json()
        leftover = [t["name"] for t in after["teams"] if t["score"] != next(b["score"] for b in teams if b["id"] == t["id"])]
        print(f"cleanup: removed {len(created_players)} players, song, rounds; active_game={after.get('active_game')}"
              f"; scores unchanged={not leftover}")
        await http.aclose()

    print("\n=== latency (ms) ===")
    labels = {
        "join": "join HTTP (30 at once)",
        "connect": "socket connect → first snapshot",
        "rtt": "ping round trip",
        "start_http": "host 開始 HTTP",
        "start_fanout": "開始 → every screen shows 'open'",
        "ack": "tap → own buzz_ack",
        "judging_fanout": "first tap → every screen shows winner",
        "judge_http": "host 答對/答錯 HTTP",
        "reopen_fanout": "答錯 → every screen reopened",
        "reveal_fanout": "答對 → every screen shows answer",
        "reconnect": "reconnect storm → snapshot",
    }
    for k, label in labels.items():
        print(f"{label:<40} {stats(report[k])}")
    # Patch vs rebuild: same phase must end up identical in what people see.
    fields = ("status", "opens_at_ms", "wrong_counts", "locked_team_ids", "cooldown_until_song", "attempts", "result")
    mismatches = 0
    for c in clients:
        for key, (first, last) in c.phase_snaps.items():
            a, b = first["round"], last["round"]
            diff = [f for f in fields if a.get(f) != b.get(f)]
            if (a.get("song") or {}).get("title") != (b.get("song") or {}).get("title"):
                diff.append("song")
            if key[1] == "revealed" and first["scores"] != last["scores"]:
                diff.append("scores")
            if diff:
                mismatches += 1
                if mismatches <= 5:
                    errors.append(f"{c.label} round {key[0]} '{key[1]}': instant update != stored state in {diff}")
    print(f"\ninstant update vs stored state: {mismatches} mismatching phases")
    print(f"buzz_ack reasons: {reasons}")
    print(f"fairness (winner = earliest tap): {fairness['ok']} ok, {fairness['bad']} wrong")
    print(f"errors: {len(errors)}")
    for e in errors[:30]:
        print("  -", e)


if __name__ == "__main__":
    asyncio.run(main())
