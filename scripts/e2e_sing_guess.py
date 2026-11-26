"""End-to-end test of the 你唱我猜 flow against a running server.

WARNING: wipes all teams, players, scores and game progress on the target
server. Run it against local dev only:

    BASE_URL=http://localhost:8000 ADMIN_PIN=0000 .venv/bin/python scripts/e2e_sing_guess.py
"""
import asyncio
import json
import time

import httpx
import websockets

import os
BASE = os.environ.get("BASE_URL", "http://localhost:8000")
WS = BASE.replace("http", "ws", 1) + "/ws"
SG = "/api/admin/games/sing_guess"


def now_ms():
    return time.time_ns() // 1_000_000


class Player:
    def __init__(self, name, token, pid, team_id):
        self.name, self.token, self.id, self.team_id = name, token, pid, team_id
        self.ws = None
        self.acks = asyncio.Queue()
        self.state = None

    async def connect(self):
        self.ws = await websockets.connect(f"{WS}?role=player&token={self.token}")
        asyncio.create_task(self._reader())

    async def _reader(self):
        try:
            async for raw in self.ws:
                m = json.loads(raw)
                if m["type"] == "buzz_ack":
                    await self.acks.put(m)
                elif m["type"] == "state":
                    self.state = m["state"]
        except Exception:
            pass

    async def send_buzz(self, round_id, ts):
        await self.ws.send(json.dumps({"type": "game", "game": "sing_guess", "action": "buzz", "round_id": round_id, "ts": ts}))

    async def next_ack(self):
        return await asyncio.wait_for(self.acks.get(), 5)

    async def buzz(self, round_id, ts):
        await self.send_buzz(round_id, ts)
        return await self.next_ack()


async def main():
    c = httpx.AsyncClient(base_url=BASE)
    tok = (await c.post("/api/admin/login", json={"pin": os.environ.get("ADMIN_PIN", "0000")})).json()["token"]
    H = {"Authorization": f"Bearer {tok}"}
    bad = await c.post("/api/admin/login", json={"pin": "9999"})
    assert bad.status_code == 401
    await c.post("/api/admin/reset", json={"clear_manual_scores": True, "clear_players": True}, headers=H)
    for t in (await c.get("/api/teams")).json():
        await c.delete(f"/api/admin/teams/{t['id']}", headers=H)

    teams = []
    for name, color in [("紅隊", "#e11d48"), ("藍隊", "#2563eb"), ("綠隊", "#16a34a")]:
        teams.append((await c.post("/api/admin/teams", json={"name": name, "color": color}, headers=H)).json()["id"])
    T1, T2, T3 = teams

    async def join(name, team):
        r = await c.post("/api/players", json={"name": name, "team_id": team})
        assert r.status_code == 200, r.text
        d = r.json()
        return Player(name, d["token"], d["player"]["id"], team)

    a1, a2, b1, c1 = await join("Alice", T1), await join("Amy", T1), await join("Bob", T2), await join("Cat", T3)
    dup = await c.post("/api/players", json={"name": "alice", "team_id": T2})
    assert dup.status_code == 409, "duplicate (case-insensitive) name must be rejected"

    song = (await c.post(f"{SG}/songs", json={"title": "小幸運", "artist": "田馥甄", "language": "華語", "difficulty": 4,
                                               "youtube": "https://www.youtube.com/watch?v=Mtb-lQr4LVQ&t=10", "audio_start_sec": 12.5}, headers=H)).json()["id"]
    up = await c.post(f"{SG}/songs/{song}/audio", files={"file": ("x.mp3", b"ID3fakeaudio" * 100, "audio/mpeg")}, headers=H)
    assert up.status_code == 200, up.text
    song_detail = (await c.get(f"{SG}/songs/{song}", headers=H)).json()
    assert song_detail["youtube_id"] == "Mtb-lQr4LVQ" and song_detail["audio_url"], song_detail
    media = await c.get(song_detail["audio_url"])
    assert media.status_code == 200 and media.content.startswith(b"ID3"), "local media served"

    await c.put(f"{SG}/config", json={"scoring_mode": "difficulty", "flat_points": 10,
                                        "difficulty_points": {"1": 10, "2": 15, "3": 20, "4": 25, "5": 30},
                                        "singer_bonus": 5, "max_wrong_cycles": 2, "reveal_media": "youtube",
                                        "auto_pause_on_buzz": True}, headers=H)

    for p in (a1, a2, b1, c1):
        await p.connect()

    # New round with explicit singer team = T3 (Cat's team) so the bonus applies.
    r = await c.post(f"{SG}/round", json={"song_id": song, "singer_team_id": T3}, headers=H)
    assert r.status_code == 200, r.text
    r2 = await c.post(f"{SG}/round", json={"song_id": song}, headers=H)
    assert r2.status_code == 409, "cannot start a new round while one is active"
    st = (await c.get("/api/state")).json()
    assert st["active_game"] == "sing_guess"
    rnd = st["game"]["round"]
    assert rnd["status"] == "ready" and rnd["song"] is None, "answer must not leak before reveal"
    assert "小幸運" not in json.dumps(st, ensure_ascii=False), "title must not leak in public state"
    rid = rnd["id"]

    # Early buzz is rejected.
    opens = (await c.post(f"{SG}/start", headers=H)).json()["opens_at_ms"]
    ack = await a1.buzz(rid, now_ms())
    assert ack["reason"] == "early", ack
    await asyncio.sleep((opens - now_ms()) / 1000 + 0.05)

    # FAIRNESS: Bob's buzz ARRIVES first but Alice TAPPED earlier (slow network) -> Alice wins.
    # Sent independently, like real phones (neither waits for the other's ack).
    t_alice = now_ms() - 30
    await b1.send_buzz(rid, now_ms())
    await asyncio.sleep(0.15)  # Alice's packet is 150ms late
    await a1.send_buzz(rid, t_alice)
    ack_b, ack_a = await b1.next_ack(), await a1.next_ack()
    assert ack_a["accepted"] and ack_b["accepted"], (ack_a, ack_b)
    await asyncio.sleep(1.0)
    st = (await c.get("/api/state")).json()["game"]["round"]
    assert st["status"] == "judging" and st["buzz"]["player_name"] == "Alice", st
    assert [b["player_name"] for b in st["buzz_list"]] == ["Alice", "Bob"], st["buzz_list"]
    print("fairness ok: delta Bob =", st["buzz_list"][1]["delta_ms"], "ms")

    # Late buzz during judging gets told how late it was.
    late = await c1.buzz(rid, now_ms())
    assert late["reason"] == "late" and late["late_by_ms"] > 0, late

    # Alice wrong -> team1 locked, others open.
    j = (await c.post(f"{SG}/judge", json={"correct": False}, headers=H)).json()
    assert j["revealed"] is False
    st = (await c.get("/api/state")).json()["game"]["round"]
    assert st["status"] == "open" and st["locked_team_ids"] == [T1], st
    await asyncio.sleep((st["opens_at_ms"] - now_ms()) / 1000 + 0.05)
    assert (await a2.buzz(rid, now_ms()))["reason"] == "locked"

    async def buzz_and_judge(p, correct):
        st = (await c.get("/api/state")).json()["game"]["round"]
        await asyncio.sleep(max(0, (st["opens_at_ms"] - now_ms()) / 1000 + 0.05))
        a = await p.buzz(rid, now_ms())
        assert a["accepted"], (p.name, a)
        await asyncio.sleep(0.6)
        st = (await c.get("/api/state")).json()["game"]["round"]
        assert st["buzz"]["player_name"] == p.name, st
        return (await c.post(f"{SG}/judge", json={"correct": correct}, headers=H)).json()

    await buzz_and_judge(b1, False)
    st = (await c.get("/api/state")).json()["game"]["round"]
    assert sorted(st["locked_team_ids"]) == sorted([T1, T2])
    await buzz_and_judge(c1, False)
    st = (await c.get("/api/state")).json()["game"]["round"]
    assert st["locked_team_ids"] == [], "everyone wrong once -> all unlocked again"
    await buzz_and_judge(a2, False)
    await buzz_and_judge(b1, False)
    j = await buzz_and_judge(c1, False)
    assert j["revealed"] is True, "all teams wrong twice -> auto reveal"
    st = (await c.get("/api/state")).json()["game"]["round"]
    assert st["status"] == "revealed" and st["result"]["reason"] == "exhausted"
    assert st["song"]["title"] == "小幸運" and st["song"]["media"] == "youtube"

    # Undo -> back to judging Cat; then correct -> 25 + singer bonus 5 for T3.
    assert (await c.post(f"{SG}/undo", headers=H)).status_code == 200
    st = (await c.get("/api/state")).json()["game"]["round"]
    assert st["status"] == "judging" and st["buzz"]["player_name"] == "Cat"
    j = (await c.post(f"{SG}/judge", json={"correct": True}, headers=H)).json()
    assert j["points"] == 25 and j["bonus"] == 5, j
    teams_state = {t["id"]: t for t in (await c.get("/api/state")).json()["teams"]}
    assert teams_state[T3]["score"] == 30 and teams_state[T3]["scores_by_game"] == {"sing_guess": 30}
    # Undo the correct verdict retracts points; redo it.
    await c.post(f"{SG}/undo", headers=H)
    assert {t["id"]: t["score"] for t in (await c.get("/api/state")).json()["teams"]}[T3] == 0
    await c.post(f"{SG}/judge", json={"correct": True}, headers=H)

    # Manual adjust shares the scoreboard.
    await c.post("/api/admin/scores", json={"team_id": T1, "points": 7, "note": "表演獎"}, headers=H)
    teams_state = {t["id"]: t for t in (await c.get("/api/state")).json()["teams"]}
    assert teams_state[T1]["score"] == 7 and teams_state[T3]["score"] == 30

    # Next round: singer rotates T3 -> T1 (first team) automatically.
    adm = (await c.get("/api/admin/state", headers=H)).json()
    assert adm["games_admin"]["sing_guess"]["next_singer_team_id"] == T1
    song2 = (await c.post(f"{SG}/songs", json={"title": "Song2", "difficulty": 1}, headers=H)).json()["id"]
    rnd_random = (await c.get(f"{SG}/random?unplayed=true", headers=H)).json()
    assert rnd_random["id"] == song2, "random unplayed picks the only unplayed song"
    await c.post(f"{SG}/round", json={"song_id": song2}, headers=H)
    st = (await c.get("/api/state")).json()["game"]["round"]
    assert st["singer_team_id"] == T1 and st["number"] == 2
    await c.post(f"{SG}/reveal", headers=H)
    st = (await c.get("/api/state")).json()["game"]["round"]
    assert st["result"]["reason"] == "skipped" and st["song"]["media"] == "cover"

    # Player removal kicks the socket.
    await c.delete(f"/api/admin/players/{a2.id}", headers=H)
    me = await c.get("/api/players/me", headers={"X-Player-Token": a2.token})
    assert me.status_code == 401

    # Podium screen + reset of this game keeps manual scores.
    assert (await c.put("/api/admin/event", json={"set_active_game": True, "active_game": "__podium"}, headers=H)).status_code == 200
    assert (await c.get("/api/state")).json()["active_game"] == "__podium"
    await c.post("/api/admin/reset", json={"game_key": "sing_guess"}, headers=H)
    teams_state = {t["id"]: t for t in (await c.get("/api/state")).json()["teams"]}
    assert teams_state[T3]["score"] == 0 and teams_state[T1]["score"] == 7
    print("ALL E2E CHECKS PASSED")


asyncio.run(main())
