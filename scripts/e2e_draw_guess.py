"""End-to-end test of 你畫我猜 against a running server.

    BASE_URL=http://localhost:8000 ADMIN_PIN=0000 python scripts/e2e_draw_guess.py

WARNING: wipes teams, players and scores on the target server. Local/dev only.
"""
import asyncio
import json
import os
import time

import httpx
import websockets

BASE = os.environ.get("BASE_URL", "http://localhost:8000").rstrip("/")
PIN = os.environ.get("ADMIN_PIN", "0000")
WS = BASE.replace("http", "ws", 1) + "/ws"
DG = "/api/admin/games/draw_guess"


class Player:
    def __init__(self, name, token, pid, team_id):
        self.name, self.token, self.id, self.team_id = name, token, pid, team_id
        self.acks: asyncio.Queue = asyncio.Queue()
        self.private = None
        self.public = None

    async def connect(self):
        self.ws = await websockets.connect(f"{WS}?role=player&token={self.token}")
        asyncio.create_task(self._reader())

    async def _reader(self):
        try:
            async for raw in self.ws:
                m = json.loads(raw)
                if m["type"] == "guess_ack":
                    await self.acks.put(m)
                elif m["type"] == "private" and m["game"] == "draw_guess":
                    self.private = m["state"]
                elif m["type"] == "state":
                    self.public = m["state"]
        except Exception:
            pass

    async def guess(self, qid, text):
        await self.ws.send(json.dumps({"type": "game", "game": "draw_guess", "action": "guess", "question_id": qid, "text": text}))
        return await asyncio.wait_for(self.acks.get(), 5)


async def settle():
    await asyncio.sleep(0.5)


async def main():
    c = httpx.AsyncClient(base_url=BASE, timeout=30)
    H = {"Authorization": "Bearer " + (await c.post("/api/admin/login", json={"pin": PIN})).json()["token"]}

    async def post(path, body=None, ok=200):
        r = await c.post(DG + path, json=body or {}, headers=H)
        assert r.status_code == ok, (path, r.status_code, r.text)
        return r.json()

    async def question():
        return (await c.get("/api/admin/state", headers=H)).json()["games_admin"]["draw_guess"]["question"]

    async def team_scores():  # the three playing teams
        return {t["id"]: t["scores_by_game"].get("draw_guess", 0) for t in (await c.get("/api/state")).json()["teams"] if t["id"] in T}

    await c.post("/api/admin/reset", json={"clear_manual_scores": True, "clear_players": True}, headers=H)
    for t in (await c.get("/api/teams")).json():
        await c.delete(f"/api/admin/teams/{t['id']}", headers=H)
    for w in (await c.get(DG + "/words", headers=H)).json():
        await c.delete(f"{DG}/words/{w['id']}", headers=H)

    T = [(await c.post("/api/admin/teams", json={"name": n, "color": col}, headers=H)).json()["id"]
         for n, col in [("紅隊", "#e11d48"), ("藍隊", "#2563eb"), ("綠隊", "#16a34a")]]
    # A team nobody joined: can't play, so it must not hold back the reveal.
    await c.post("/api/admin/teams", json={"name": "空隊", "color": "#64748b"}, headers=H)

    async def join(name, team):
        d = (await c.post("/api/players", json={"name": name, "team_id": team})).json()
        p = Player(name, d["token"], d["player"]["id"], team)
        await p.connect()
        return p

    a1, a2, a3 = await join("A1", T[0]), await join("A2", T[0]), await join("A3", T[0])
    b1, b2 = await join("B1", T[1]), await join("B2", T[1])
    c1, c2 = await join("C1", T[2]), await join("C2", T[2])
    players = {p.id: p for p in (a1, a2, a3, b1, b2, c1, c2)}

    # Word bank: import with aliases; duplicates skipped.
    imp = await post("/words-import", {"text": "長頸鹿, 麒麟鹿\n珍珠奶茶，珍奶\nIron Man, 鋼鐵人\n長頸鹿", "category": "測試"})
    assert imp == {"added": 3, "skipped": 1}, imp
    words = {w["word"]: w for w in (await c.get(DG + "/words", headers=H)).json()}
    assert words["珍珠奶茶"]["aliases"] == ["珍奶"]
    rnd = (await c.get(DG + "/random?unused=true&category=測試", headers=H)).json()
    assert rnd["word"] in words

    await c.put(DG + "/config", json={"max_attempts": 3, "attempt_points": [30, 20, 10], "rank_bonus": [15, 10, 5],
                                      "time_limit_sec": 0, "auto_exact": True, "auto_reveal": True}, headers=H)

    # ---- Q1: 長頸鹿
    await post("/question", {"word_id": words["長頸鹿"]["id"]})
    await post("/question", {"word": "x"}, ok=409)  # one at a time
    q = await question()
    st = (await c.get("/api/state")).json()
    assert st["active_game"] == "draw_guess"
    assert "長頸鹿" not in json.dumps(st, ensure_ascii=False), "word must not be in the public state"
    guessers = {t["team_id"]: t["guesser_player_id"] for t in q["teams"] if t["team_id"] in T}
    assert guessers == {T[0]: a1.id, T[1]: b1.id, T[2]: c1.id}, "first question: first player of each team guesses"
    await settle()
    assert a2.private["role"] == "drawer" and a2.private["word"] is None, "word hidden until start"
    assert st["game"]["question"]["category"] is None and q["category"] == "測試", "分類提示 only once started (host sees it)"

    await post("/start")
    await settle()
    assert a2.private["word"] == "長頸鹿" and a1.private["role"] == "guesser" and a1.private["word"] is None
    assert "長頸鹿" not in json.dumps((await c.get("/api/state")).json(), ensure_ascii=False)
    assert (await c.get("/api/state")).json()["game"]["question"]["category"] == "測試", "分類提示 shown once started"
    qid = q["id"]

    # Drawers can't guess; guessers can.
    assert (await a2.guess(qid, "長頸鹿"))["reason"] == "not_guesser"
    # Blue: wrong-ish text -> pending, can't guess again while pending.
    t_blue = time.time()
    assert (await b1.guess(qid, "長脖子的鹿"))["reason"] == "pending"
    assert (await b1.guess(qid, "鹿"))["reason"] == "pending", "one guess at a time"
    await asyncio.sleep(0.3)
    # Red: exact match (spaces/case ignored) -> auto correct, AFTER blue's submission.
    assert (await a1.guess(qid, " 長 頸 鹿 "))["reason"] == "correct"
    assert (await a1.guess(qid, "長頸鹿"))["reason"] == "correct", "already done"
    # Blue's earlier guess is still waiting: red's rank (and points) could
    # change, so they're held back -- not public, not on the scoreboard.
    await settle()
    pub_red = next(t for t in (await c.get("/api/state")).json()["game"]["question"]["teams"] if t["team_id"] == T[0])
    # Until then everyone but the host sees red as still waiting for a verdict.
    assert pub_red["status"] == "pending" and pub_red["held"], pub_red
    assert [a["verdict"] for a in pub_red["attempts"]] == ["pending"] and pub_red["attempt_no"] is None, pub_red
    assert pub_red["rank"] is None and pub_red["points"] == 0 and pub_red["bonus"] == 0, pub_red
    assert [g["verdict"] for g in a1.private["team_guesses"]] == ["pending"], a1.private
    adm_red = next(t for t in (await question())["teams"] if t["team_id"] == T[0])
    assert adm_red["status"] == "correct" and adm_red["attempts"][0]["verdict"] == "correct", adm_red
    assert adm_red["held"] and adm_red["points"] == 30, "host still sees the provisional numbers"
    assert (await team_scores())[T[0]] == 0, "held points aren't on the scoreboard yet"
    # Host judges blue's earlier guess correct -> blue ranks FIRST (submission time wins).
    q = await question()
    blue_guess = next(t for t in q["teams"] if t["team_id"] == T[1])["attempts"][0]["id"]
    await post("/judge", {"guess_id": blue_guess, "correct": True})
    s = await team_scores()
    assert s[T[1]] == 30 + 15 and s[T[0]] == 30 + 10, s
    pub_red = next(t for t in (await c.get("/api/state")).json()["game"]["question"]["teams"] if t["team_id"] == T[0])
    assert not pub_red["held"] and pub_red["status"] == "correct" and pub_red["rank"] == 2 and pub_red["points"] == 30, "released once judged"
    await settle()
    assert [g["verdict"] for g in a1.private["team_guesses"]] == ["correct"], a1.private
    assert (await question())["status"] == "active", "green is still playing -> answer stays hidden"
    # Green: alias? no — 2 wrong, then correct on 3rd -> 10 + 5.
    for txt in ("馬", "斑馬"):
        assert (await c1.guess(qid, txt))["reason"] == "pending"
        # Red and blue finished before green's waiting guess: can't be overtaken, stay released.
        assert await team_scores() == {T[0]: 40, T[1]: 45, T[2]: 0}
        q = await question()
        gid = next(t for t in q["teams"] if t["team_id"] == T[2])["attempts"][-1]["id"]
        await post("/judge", {"guess_id": gid, "correct": False})
        assert (await question())["status"] == "active", "green still has attempts left"
    assert (await c1.guess(qid, "長頸鹿"))["reason"] == "correct"
    await settle()
    q = await question()
    assert q["status"] == "revealed", "all teams done -> auto reveal"
    s = await team_scores()
    assert s == {T[0]: 40, T[1]: 45, T[2]: 15}, s
    assert (await c.get("/api/state")).json()["game"]["question"]["word"] == "長頸鹿", "word public after reveal"

    # DQ after the fact: blue -> 0, red/green move up a rank.
    await post("/dq", {"team_id": T[1], "dq": True})
    s = await team_scores()
    assert s == {T[0]: 45, T[1]: 0, T[2]: 20}, s
    await post("/dq", {"team_id": T[1], "dq": False})
    assert await team_scores() == {T[0]: 40, T[1]: 45, T[2]: 15}

    # ---- Q2: alias auto-match, out of attempts, undo, host-correct, rotation
    await post("/question", {"word_id": words["珍珠奶茶"]["id"]})
    q = await question()
    guessers = {t["team_id"]: t["guesser_player_id"] for t in q["teams"] if t["team_id"] in T}
    assert guessers == {T[0]: a2.id, T[1]: b2.id, T[2]: c2.id}, "guesser rotates"
    await post("/guesser", {"team_id": T[0], "player_id": a3.id})  # host override
    await post("/guesser", {"team_id": T[0], "player_id": b1.id}, ok=400)  # not in team
    await post("/start")
    qid = q["id"]
    assert (await a2.guess(qid, "珍奶"))["reason"] == "not_guesser"
    assert (await a3.guess(qid, "ＰＥＡＲＬ"))["reason"] == "pending"
    q = await question()
    gid = next(t for t in q["teams"] if t["team_id"] == T[0])["attempts"][-1]["id"]
    await post("/judge", {"guess_id": gid, "correct": False})
    await post("/undo", {"team_id": T[0]})  # verdict back to pending
    q = await question()
    red = next(t for t in q["teams"] if t["team_id"] == T[0])
    assert red["status"] == "pending" and red["attempts"][0]["verdict"] == "pending"
    await post("/undo", {"team_id": T[0]})  # withdraw the pending guess entirely
    assert (await a3.guess(qid, "珍奶"))["reason"] == "correct", "alias auto-matches"
    for txt in ("咖啡", "紅茶", "綠茶"):  # blue runs out
        assert (await b2.guess(qid, txt))["reason"] == "pending"
        q = await question()
        gid = next(t for t in q["teams"] if t["team_id"] == T[1])["attempts"][-1]["id"]
        await post("/judge", {"guess_id": gid, "correct": False})
    assert (await b2.guess(qid, "珍奶"))["reason"] == "out"
    await post("/host-correct", {"team_id": T[2]})  # green said it out loud
    await settle()
    q = await question()
    assert q["status"] == "revealed"
    s = await team_scores()
    assert s == {T[0]: 40 + 45, T[1]: 45, T[2]: 15 + 30 + 10}, s

    # ---- Q3: time limit -> auto reveal; late guess rejected
    await c.put(DG + "/config", json={"max_attempts": 3, "attempt_points": [30, 20, 10], "rank_bonus": [15, 10, 5],
                                      "time_limit_sec": 2, "auto_exact": True, "auto_reveal": True,
                                      "category_hint": False}, headers=H)
    await post("/question", {"word_id": words["Iron Man"]["id"]})
    await post("/start")
    qid = (await question())["id"]
    assert (await question())["category"] == "測試", "host always sees the category"
    assert (await c.get("/api/state")).json()["game"]["question"]["category"] is None, "分類提示 OFF"
    assert (await a1.guess(qid, "ironman"))["reason"] == "correct"
    await asyncio.sleep(2.4)
    q = await question()
    assert q["status"] == "active", "time up closes guessing but doesn't reveal (blue/green not done)"
    assert (await b1.guess(qid, "鋼鐵人"))["reason"] == "time_up"
    assert "Iron Man" not in json.dumps((await c.get("/api/state")).json(), ensure_ascii=False)
    await post("/reveal")
    assert (await question())["status"] == "revealed"

    # Delete question retracts its points.
    before = await team_scores()
    await post("/delete-question")
    after = await team_scores()
    assert after[T[0]] == before[T[0]] - 45, (before, after)

    # Reset the game clears everything.
    await c.post("/api/admin/reset", json={"game_key": "draw_guess"}, headers=H)
    assert await team_scores() == {T[0]: 0, T[1]: 0, T[2]: 0}
    for p in players.values():
        await p.ws.close()
    print("ALL DRAW-GUESS E2E CHECKS PASSED")


asyncio.run(main())
