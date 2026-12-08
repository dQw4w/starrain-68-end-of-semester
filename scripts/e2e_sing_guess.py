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
                if m["type"] in ("buzz_ack", "singer_ack"):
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
    cid = await join("Cid", T3)  # sings round 1; teammate Cat guesses
    dup = await c.post("/api/players", json={"name": "alice", "team_id": T2})
    assert dup.status_code == 409, "duplicate (case-insensitive) name must be rejected"

    song = (await c.post(f"{SG}/songs", json={"title": "小幸運", "artist": "田馥甄", "language": "華語", "difficulty": 4,
                                               "youtube": "https://www.youtube.com/watch?v=Mtb-lQr4LVQ&t=10",
                                               "video_start_sec": 10, "audio_start_sec": 12.5}, headers=H)).json()["id"]
    up = await c.post(f"{SG}/songs/{song}/audio", files={"file": ("x.mp3", b"ID3fakeaudio" * 100, "audio/mpeg")}, headers=H)
    assert up.status_code == 200, up.text
    song_detail = (await c.get(f"{SG}/songs/{song}", headers=H)).json()
    assert song_detail["youtube_id"] == "Mtb-lQr4LVQ" and song_detail["audio_url"], song_detail
    # One 起始時間 for YouTube and the audio file: a separate audio start is ignored.
    assert song_detail["video_start_sec"] == 10 and "audio_start_sec" not in song_detail, song_detail
    media = await c.get(song_detail["audio_url"])
    assert media.status_code == 200 and media.content.startswith(b"ID3"), "local media served"

    await c.put(f"{SG}/config", json={"scoring_mode": "difficulty", "flat_points": 10,
                                        "difficulty_points": {"1": 10, "2": 15, "3": 20, "4": 25, "5": 30},
                                        "singer_bonus": 5, "max_attempts": 3, "wrong_cooldown_sec": 2, "reveal_media": "youtube",
                                        "auto_pause_on_buzz": True, "singer_mode": "rotate"}, headers=H)

    for p in (a1, a2, b1, c1, cid):
        await p.connect()

    # New round: T3 sings (Cid on stage); Cat (T3) answering right earns T3 the points + the singer bonus.
    r = await c.post(f"{SG}/round", json={"song_id": song, "singer_team_id": T3, "singer_player_id": cid.id}, headers=H)
    assert r.status_code == 200, r.text
    r2 = await c.post(f"{SG}/round", json={"song_id": song}, headers=H)
    assert r2.status_code == 409, "cannot start a new round while one is active"
    st = (await c.get("/api/state")).json()
    assert st["active_game"] == "sing_guess"
    rnd = st["game"]["round"]
    assert rnd["status"] == "ready" and rnd["song"] is None, "answer must not leak before reveal"
    assert "小幸運" not in json.dumps(st, ensure_ascii=False), "title must not leak in public state"
    assert rnd["language"] is None and "華語" not in json.dumps(st, ensure_ascii=False), \
        "language hidden while 準備中 (teams would pick their singer by it)"
    rid = rnd["id"]
    assert rnd["singer_player_id"] == cid.id and rnd["singer_player_name"] == "Cid"

    # Early buzz is rejected.
    opens = (await c.post(f"{SG}/start", headers=H)).json()["opens_at_ms"]
    await asyncio.sleep(0.1)
    assert a1.state["game"]["round"]["language"] == "華語", "language shown once the song plays (instant patch)"
    assert (await c.get("/api/state")).json()["game"]["round"]["language"] == "華語"
    ack = await a1.buzz(rid, now_ms())
    assert ack["reason"] == "early", ack
    await asyncio.sleep((opens - now_ms()) / 1000 + 0.05)
    assert (await cid.buzz(rid, now_ms()))["reason"] == "singer", "the singer can't buzz"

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

    # Alice wrong -> team1 cools down (2s in this test); everyone else can buzz.
    j = (await c.post(f"{SG}/judge", json={"correct": False}, headers=H)).json()
    assert j["revealed"] is False
    st = (await c.get("/api/state")).json()["game"]["round"]
    assert st["status"] == "open" and st["locked_team_ids"] == [], st
    assert list(st["cooldown_until_song"]) == [str(T1)] and st["max_attempts"] == 3, st
    await asyncio.sleep((st["opens_at_ms"] - now_ms()) / 1000 + 0.05)
    assert (await a2.buzz(rid, now_ms()))["reason"] == "cooldown", "teammate of the wrong answer must wait"

    def cooldown_ends_at(st, team):
        """Server ms when the team's cooldown ends, if the song clock keeps running."""
        until = st["cooldown_until_song"].get(str(team))
        if until is None:
            return 0
        clock = st["song_clock"]
        return (clock["started_ms"] or now_ms()) + (until - clock["base_ms"])

    # The cooldown runs on the SONG clock: time spent judging other teams doesn't count.
    assert (await b1.buzz(rid, now_ms()))["accepted"]
    await asyncio.sleep(0.6)
    st = (await c.get("/api/state")).json()["game"]["round"]
    assert st["status"] == "judging" and st["song_clock"]["started_ms"] is None, "song clock frozen while judging"
    frozen = st["song_clock"]["base_ms"]
    await asyncio.sleep(3)  # longer than the whole 2s cooldown, in real time
    await c.post(f"{SG}/judge", json={"correct": False}, headers=H)
    st = (await c.get("/api/state")).json()["game"]["round"]
    assert st["song_clock"]["base_ms"] == frozen, "judging time isn't song time"
    assert str(T1) in st["cooldown_until_song"], "T1 still cooling: only ~1.2s of song has played since its wrong answer"
    assert st["cooldown_until_song"][str(T1)] - frozen > 500, st

    async def buzz_and_judge(p, correct):
        st = (await c.get("/api/state")).json()["game"]["round"]
        wait_until = max(st["opens_at_ms"], cooldown_ends_at(st, p.team_id))
        await asyncio.sleep(max(0, (wait_until - now_ms()) / 1000 + 0.05))
        a = await p.buzz(rid, now_ms())
        assert a["accepted"], (p.name, a)
        await asyncio.sleep(0.6)
        st = (await c.get("/api/state")).json()["game"]["round"]
        assert st["buzz"]["player_name"] == p.name, st
        return (await c.post(f"{SG}/judge", json={"correct": correct}, headers=H)).json()

    await buzz_and_judge(c1, False)
    await buzz_and_judge(a2, False)  # T1's cooldown is over -> may buzz again (2nd wrong)
    await buzz_and_judge(a1, False)  # T1's 3rd wrong -> out
    st = (await c.get("/api/state")).json()["game"]["round"]
    assert st["locked_team_ids"] == [T1] and st["wrong_counts"][str(T1)] == 3, st
    await asyncio.sleep(2.1)
    assert (await a2.buzz(rid, now_ms()))["reason"] == "out", "3 wrong answers -> out for this question"
    await buzz_and_judge(b1, False)
    await buzz_and_judge(c1, False)
    await buzz_and_judge(b1, False)  # T2 out
    j = await buzz_and_judge(c1, False)  # T3 out -> every team out
    assert j["revealed"] is True, "all teams out of attempts -> auto reveal"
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
    assert st["singer_player_id"] == a1.id, "singer picked automatically: T1's first player"
    # Host changes the team -> that team's next singer; then picks someone specific.
    assert (await c.post(f"{SG}/singer", json={"team_id": T2, "auto": True}, headers=H)).status_code == 200
    assert (await c.get("/api/state")).json()["game"]["round"]["singer_player_id"] == b1.id
    assert (await c.post(f"{SG}/singer", json={"team_id": T1, "player_id": a2.id}, headers=H)).status_code == 200
    assert (await c.post(f"{SG}/singer", json={"team_id": T1, "player_id": b1.id}, headers=H)).status_code == 400
    assert (await c.get("/api/state")).json()["game"]["round"]["singer_player_id"] == a2.id
    await c.post(f"{SG}/reveal", headers=H)
    nxt = (await c.get("/api/admin/state", headers=H)).json()["games_admin"]["sing_guess"]["next_singers"]
    assert nxt[str(T1)]["id"] == a1.id and nxt[str(T3)]["id"] == c1.id, "rotation continues after the last singer"

    st = (await c.get("/api/state")).json()["game"]["round"]
    assert st["result"]["reason"] == "skipped" and st["song"]["media"] == "cover"

    # "team" singer mode: nobody assigned; the singing team claims it on their phones.
    cfg = (await c.get(f"{SG}/config", headers=H)).json()
    await c.put(f"{SG}/config", json={**{k: cfg[k] for k in ("scoring_mode", "flat_points", "difficulty_points", "singer_bonus",
                                                             "max_attempts", "wrong_cooldown_sec", "reveal_media", "auto_pause_on_buzz")},
                                      "singer_mode": "team", "language_hint": False}, headers=H)
    song3 = (await c.post(f"{SG}/songs", json={"title": "Song3", "difficulty": 1, "language": "英語"}, headers=H)).json()["id"]
    await c.post(f"{SG}/round", json={"song_id": song3, "singer_team_id": T1}, headers=H)
    st = (await c.get("/api/state")).json()["game"]["round"]
    assert st["singer_player_id"] is None and st["singer_mode"] == "team", "team mode: nobody assigned"
    rid3 = st["id"]

    async def singer_action(p, action):
        await p.ws.send(json.dumps({"type": "game", "game": "sing_guess", "action": action, "round_id": rid3}))
        return await asyncio.wait_for(p.acks.get(), 3)

    assert (await singer_action(b1, "claim_singer"))["reason"] == "not_singer_team"
    assert (await singer_action(a2, "claim_singer"))["ok"]
    await asyncio.sleep(0.3)
    assert (await c.get("/api/state")).json()["game"]["round"]["singer_player_id"] == a2.id
    # Once chosen it's final: no taking over, no stepping back.
    assert (await singer_action(a1, "claim_singer"))["reason"] == "taken", "no 換我唱"
    assert (await singer_action(a2, "release_singer"))["reason"] == "taken", "no 我不唱了"
    await asyncio.sleep(0.3)
    assert (await c.get("/api/state")).json()["game"]["round"]["singer_player_id"] == a2.id
    opens3 = (await c.post(f"{SG}/start", headers=H)).json()["opens_at_ms"]
    await asyncio.sleep(0.1)
    assert a1.state["game"]["round"]["language"] is None, "語言提示 OFF: not in the instant patch"
    assert (await c.get("/api/state")).json()["game"]["round"]["language"] is None, "語言提示 OFF"
    await asyncio.sleep((opens3 - now_ms()) / 1000 + 0.05)
    assert (await a2.buzz(rid3, now_ms()))["reason"] == "singer", "whoever claimed can't buzz"
    # The host can still change it.
    assert (await c.post(f"{SG}/singer", json={"team_id": T1, "player_id": a1.id}, headers=H)).status_code == 200
    assert (await c.get("/api/state")).json()["game"]["round"]["singer_player_id"] == a1.id

    # Another team answers right: they get the points, the singer's team (T1) the bonus.
    before = {t["id"]: t["score"] for t in (await c.get("/api/state")).json()["teams"]}
    await asyncio.sleep(0.2)
    assert (await b1.buzz(rid3, now_ms()))["accepted"]
    await asyncio.sleep(0.6)
    j = (await c.post(f"{SG}/judge", json={"correct": True}, headers=H)).json()
    assert j["points"] == 10 and j["bonus"] == 5, j
    after = {t["id"]: t["score"] for t in (await c.get("/api/state")).json()["teams"]}
    assert after[T2] - before[T2] == 10 and after[T1] - before[T1] == 5, (before, after)
    # Singer cheated (noticed after the reveal): question voided, every point taken back.
    assert (await c.post(f"{SG}/singer-cheat", headers=H)).status_code == 200
    st = (await c.get("/api/state")).json()
    assert st["game"]["round"]["result"]["reason"] == "cheat" and st["game"]["round"]["result"]["points"] == 0
    assert {t["id"]: t["score"] for t in st["teams"]} == before, "cheat retracts the round's points"
    assert (await c.post(f"{SG}/singer-cheat", headers=H)).status_code == 409
    assert (await c.post(f"{SG}/undo", headers=H)).status_code == 409, "a cheat verdict can't be undone"

    # Cheat during the song: skipped straight away.
    song5 = (await c.post(f"{SG}/songs", json={"title": "Song5", "difficulty": 1}, headers=H)).json()["id"]
    await c.post(f"{SG}/round", json={"song_id": song5, "singer_team_id": T2}, headers=H)
    await c.post(f"{SG}/start", headers=H)
    assert (await c.post(f"{SG}/singer-cheat", headers=H)).status_code == 200
    st = (await c.get("/api/state")).json()["game"]["round"]
    assert st["status"] == "revealed" and st["result"]["reason"] == "cheat"

    # The bonus must stay below the points for a correct answer.
    bad = {**{k: cfg[k] for k in ("scoring_mode", "flat_points", "difficulty_points", "max_attempts",
                                   "wrong_cooldown_sec", "reveal_media", "auto_pause_on_buzz")}, "singer_mode": "team"}
    assert (await c.put(f"{SG}/config", json={**bad, "singer_bonus": 10}, headers=H)).status_code == 400, "bonus == lowest points"
    assert (await c.put(f"{SG}/config", json={**bad, "singer_bonus": 9}, headers=H)).status_code == 200
    await c.put(f"{SG}/config", json={**{k: cfg[k] for k in ("scoring_mode", "flat_points", "difficulty_points", "singer_bonus",
                                                             "max_attempts", "wrong_cooldown_sec", "reveal_media", "auto_pause_on_buzz")},
                                      "singer_mode": "rotate"}, headers=H)
    assert (await singer_action(a1, "claim_singer"))["reason"] in ("rotate", "closed")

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
