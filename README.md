# 期末遊戲大會 (End of Semester Games)

A platform for live party games, played in a room with a projector, a host
laptop, and everyone's phones. Teams, players and **one shared scoreboard**
live at the platform level. Each game is a pluggable module. Two games so far,
played in this order: **你畫我猜** (one-stroke relay drawing) and **你唱我猜**
(described in [outline.txt](outline.txt)).

| Page | Who | What |
|---|---|---|
| `/display` | projector | live scores, current question, buzz winner, answer reveal + MV, join QR code, podium |
| `/play` | every player's phone | join with a name (team comes from the QR code), then the active game's controls |
| `/qr` | print it | one QR code per team; scanning it joins that team |
| `/admin` | host (PIN) | teams/players, switch game on screen, manual score adjust, each game's console |

## Stack

Built like `starrain-68-metro-rush`: one Docker image. Vite builds the
frontend into `backend/static`, and FastAPI serves both the API and the SPA.

- **Backend**: FastAPI + `asyncpg` (raw SQL, real transactions) and one
  WebSocket endpoint that pushes full state snapshots.
- **Frontend**: React + Vite + TypeScript + Tailwind.
- **Database**: Postgres. Locally a compose container; in production a
  Supabase project (used as plain Postgres).
- **File storage** (uploaded song audio): by default a table in the same
  database (`eos_media`), so a deploy needs only `DATABASE_URL`. Optionally
  Supabase Storage (set `SUPABASE_URL` + `SUPABASE_SERVICE_KEY`), with a
  private bucket and signed URLs. Supabase's free plan gives the database
  500 MB, shared with anything else in the project, and a song is about 4 MB.
  For a big library, use Storage.

## Scoring across games

**總覽 → 比分** switches between:

- **合併計分**: one total across all games. The projector and phones rank teams
  by it, and 🏆 頒獎台 shows the final total.
- **分開計分**: each game is ranked on its own. While a game is on screen, the
  projector and phones show that game's scores and ranks. The lobby shows each
  game's score side by side, and the screen switcher has one podium per game
  (頒獎台：你畫我猜 / 頒獎台：你唱我猜).

It can be switched at any time; the score records don't change. Manual
adjustments choose which game they count toward (計入). In combined mode they
can also be 不分遊戲, which only affects the total.

## Joining

Each team has its own QR code: the projector's lobby shows them all, and
**/qr** (admin → 🔳 各隊 QR) is a printable sheet. A team's code opens
`/play?team=<id>`, so players only type their name. Plain `/play` still lets
them pick a team.

## 你畫我猜 — how a question works

Physical whiteboards. The app handles the word, the guesses and the scoring.

1. **/admin → 你畫我猜 → 控制台**: pick a word from the word bank (or 🎲, or
   type one on the spot, with optional accepted aliases). Every team gets the
   same word. Each team's guesser rotates through its players automatically
   (an online player is preferred); the host can change it per team.
2. **▶ 開始**: every drawer's phone shows the word; the guesser's phone and
   the projector don't. Teammates take turns drawing, one stroke each.
3. The guesser types a guess on their phone. An exact match with the word or
   an alias (ignoring case, full/half width, spaces, punctuation) is correct
   automatically; anything else waits for the host's ✔ / ✘. 3 attempts per
   question (configurable).
4. Score = points for the attempt it took (default 30 / 20 / 10) + a speed
   bonus by finishing order (default +15 / +10 / +5). Order is by when the
   correct guess *reached the server*, not when the host judged it.
5. **🚫 DQ** per team (rule violation): 0 points for the question, and the
   team leaves the ranking. **↶ 撤銷** takes back the team's last verdict;
   **✔ 主持人判對** counts a spoken answer. Scores are recomputed after every
   change, so fixing a mistake after the reveal is safe.
6. The answer is revealed automatically only once **every** team is done:
   guessed right, used up its attempts, or was DQ'd. (A team with no players
   doesn't count.) The optional time limit only closes guessing; the host then
   reveals with **公布答案**, which asks for confirmation while any team is
   still playing.

Word bank: **題庫** — add words with aliases and a category, or paste many at
once (one per line, aliases after commas: `長頸鹿, 麒麟鹿`).

## 你唱我猜 — how a round works

1. The host picks a song in **/admin → 你唱我猜 → 控制台**: from the list,
   or 🎲 at random filtered by language, difficulty or "not played yet". The
   singing team rotates automatically. Who sings is set in 規則設定 → 演唱者:
   - **隊伍自己決定** (default): the singing team talks it over, and the singer
     presses **我來唱** on their phone. First press wins and it's final: no
     taking over, no stepping back (only the host can change it).
   - **自動輪替**: the next player of the team is assigned automatically (join
     order, preferring players whose phones are connected).

   Either way the host can set or change the singer, before or during the
   round. The singer's phone says **你是演唱者！** and has no buzz button, and
   the server rejects any buzz from them. The singer's phone, the 我來唱 box
   and the projector (before the song starts) show the singing rules: imitate
   the original singer as well as you can (even in a language you don't
   speak; no humming just the tune), don't say the title except where it's in
   the lyrics, and sing along with what's in the headphones (no jumping to
   the chorus).
2. **▶ 開始播放並開放搶答** starts the audio on the host laptop. The stage
   headphones are plugged into that laptop. Buzzing opens on every phone at
   the same moment.
3. The first valid buzz pauses the headphones, if 自動暫停 is on. The
   projector shows who buzzed and their team. The host presses **✔ 答對** or
   **✘ 答錯**.
4. After a wrong answer, buzzing reopens for everyone except that team, which
   has to wait until 15 more seconds of the *song* have played. The cooldown
   runs on a song clock: it only runs while buzzing is open, and stands still
   while another team's buzz is being judged. Each team gets 3 wrong answers
   per question, then it's out. When every team (with players) is out, the
   answer is revealed automatically. Both numbers are in 規則設定. Phones and
   the projector show each team's ✘ count and its countdown (⏳).
5. Reveal: the projector shows the title and artist and plays the YouTube MV,
   or the cover art plus the uploaded audio. Each song has two start points
   in the song editor: the guessing start (起始時間, e.g. up to ~5 s before
   the first verse; shared by YouTube and the uploaded audio file) and **公布答案時開始播放的秒數** (e.g. the chorus). Leave
   the second one blank to reuse the guessing start.
6. Scoring: a flat number of points, or points per difficulty (1–5★), for the
   team that answers right. Whenever *any* team answers right, the singer's
   team also gets the 演唱加分 bonus, which must be smaller than the lowest
   points for a correct answer (saving the settings checks this). Every
   number is set in **規則設定**.
7. **🚫 演唱者作弊**: if the singer broke the rules, the question is skipped
   and nobody scores, the singer's team included. It works during the song or
   after the reveal, when it takes back the points already given. It can't be
   undone.

Things you can fix mid-game: **↶ 撤銷判定** undoes the last 答對/答錯 for the
current question, including its points. **刪除本題** removes the question so
the song counts as unplayed again. **公布答案（跳過）** skips the question.
**總覽 → 手動調整** adds or removes points by hand.

### One laptop, two screens

The host laptop can run both pages: **/admin** on the laptop screen and
**/display** in a second Chrome window, full screen on the HDMI projector.

1. Connect the Bluetooth headphones first, then set the Mac's sound output
   to **HDMI** (Control Center → Sound). macOS switches the output to Bluetooth
   whenever the headphones connect, so check it again after reconnecting.
2. On /admin, under the song player, click **選擇輸出裝置（耳機）** and choose
   the headphones. Chrome asks for microphone permission once; that's only to
   list the device names. The choice is remembered.

The projector page (MV, cover audio, sound effects) plays to the system
output (HDMI), and the headphone audio goes to the device you picked. A
YouTube video can't be sent to a chosen device, so a song without an
uploaded audio file would play its headphone audio through the projector.
Download audio files for every song first (the admin player warns about
this). Device choice needs Chrome or Edge, on `localhost` or https.

### Song library

Each entry holds: title, artist, language, difficulty, YouTube link plus
start time, uploaded audio file plus start time (to skip the intro), an
optional cover image URL, and notes. The editor has preview buttons and
**⏱ 設為目前位置**, which sets a start point while you listen. Without an
uploaded file, the headphones play the YouTube audio instead (an ad may play
— upload files to avoid that).

A song with a YouTube link but no file shows **⬇ 從 YouTube 下載音檔**. The
server downloads the audio track with yt-dlp and stores it like an upload.
**⬇ 從 YouTube 補齊音檔** in the library toolbar does the same for every
such song, one at a time. YouTube sometimes blocks cloud servers ("Sign in
to confirm you're not a bot"). If that happens on Render, give it YouTube cookies:

1. Sign in to YouTube in a **private window** with a spare Google account. Only
   YouTube cookies are needed, and the account is the one at risk.
2. Export them with `yt-dlp --cookies-from-browser chrome --cookies all.txt
   --skip-download "https://www.youtube.com/watch?v=bu7nU9Mhpyo"` (or the "Get
   cookies.txt LOCALLY" extension). Keep only the YouTube/Google lines:
   `grep -E '^#|youtube\.com|google\.com' all.txt > cookies.txt`. Then delete
   `all.txt`, which holds every site's cookies. Close the private window so
   YouTube doesn't rotate the exported cookies.
3. Render → service → **Environment → Secret Files** → add `cookies.txt` with
   that content, then add env var `YTDLP_COOKIES=/etc/secrets/cookies.txt`.
   (Pasting the file's contents directly into `YTDLP_COOKIES` also works.)

Or run the app locally against the same database and download from there. Use **匯入/匯出** to back up the library as
JSON.

**About ads:** no YouTube embed can promise there won't be ads. The reveal
uses `youtube-nocookie.com`. To guarantee no ads on the projector, set
規則設定 → 公布答案時播放 → **封面＋音檔**.

### 搶答公平性 (fair buzzing)

A buzz is won by **when the player tapped**, not by when the tap reached the
server. A player on slow mobile data doesn't lose a race they actually won.

- Every phone keeps estimating its offset to the server clock with
  NTP-style ping/pong over the WebSocket. It uses the lowest-RTT sample.
- Buzzing opens at a server time scheduled ~1.2s ahead (`BUZZ_OPEN_DELAY_MS`).
  Every phone unlocks at that same real moment, no matter when the message
  reached it.
- The tap time comes from the `pointerdown` event's own timestamp, converted
  to server time. Neither the network nor render lag can change it.
- After the first buzz arrives, the server waits `BUZZ_WINDOW_MS` (400ms) for
  slower connections, then awards the earliest tap. The projector shows the
  runners-up with their delay, e.g. "+0.031s".
- A reported tap time is clamped to `[arrival − BUZZ_MAX_SKEW_MS, arrival]`.
  A wrong or forged clock can gain at most that much, and can never claim a
  time after the server received the buzz.

`scripts/e2e_sing_guess.py` checks this: a buzz that arrives 150ms later but
was tapped 30ms earlier wins.

## Local development

```bash
cp .env.example .env            # defaults match docker-compose's db service
docker compose up -d db         # Postgres on localhost:5434

python3 -m venv .venv && .venv/bin/pip install -r backend/requirements.txt
cd backend && ../.venv/bin/uvicorn main:app --reload    # http://localhost:8000

cd frontend && npm install && npm run dev   # http://localhost:5173 (proxies /api, /ws, /media)
```

The schema is created automatically on boot (idempotent `schema.sql` files).
Log in at `/admin` with `ADMIN_PIN` (default `0000` — **change it**). Then:
create teams → add songs → open `/display` on the projector (click once to
enable sound) → players scan the QR code.

**Running on a laptop for a real event (no Render):** open `/display` and
`/admin` on that laptop as **`http://localhost:…`**. YouTube refuses to embed
on IP-address origins (`0.0.0.0`, `127.0.0.1`, `192.168.x.x`) and shows "This
video is unavailable", so the app redirects loopback addresses to
`localhost`. Phones can't open `localhost`, though, so the QR code uses the
**join URL** instead: `up.sh` sets it to `http://<LAN IP>:8002` automatically,
and you can override it in **總覽 → 玩家加入網址** (or `PUBLIC_URL` in `.env`).
On Render none of this matters: the https domain works for both.

Uploaded audio goes into the database (`eos_media`) unless Supabase Storage is
configured. `MEDIA_STORAGE=disk` stores it in `backend/media/` instead. That's
fine locally, but Render wipes it on every deploy.

To test the whole flow (**this wipes the target server's teams, players and
scores**):

```bash
BASE_URL=http://localhost:8000 .venv/bin/python scripts/e2e_sing_guess.py
BASE_URL=http://localhost:8000 .venv/bin/python scripts/e2e_draw_guess.py
```

Load test (safe on the deployment when no game is running; it removes
everything it creates). 30 players (10 per team) join, connect like phones,
and nearly everyone presses 搶答 at once, for a few questions, plus a
reconnect storm. It reports latencies, fairness, errors, and whether each
screen's instant update matched the stored state:

```bash
BASE_URL=https://….onrender.com ADMIN_PIN=… .venv/bin/python scripts/load_test.py
# optional: ROUNDS=3 PER_TEAM=10 SPREAD_MS=80 HOST_DELAY=1.0
```

Why it's fast with a remote database (~150 ms per query from Render to
Supabase): 你唱我猜 keeps the current question in memory (refreshed after
every change, under the game lock), so a buzz needs no query, and 開始 / 答對 /
答錯 update every screen first and write to the database after. Admin
sessions are re-checked in the database at most every 5 minutes.

Docker, the same image as production:

```bash
./build.sh      # frontend + backend → one image
./up.sh         # http://localhost:8002 (compose app + db)
```

## Deploying to Render

1. **Supabase**: create a project.
   - **Database URL**: Project Settings → Database → Connection string →
     **Session pooler** or **Transaction pooler**. The host contains
     `pooler.supabase.com`. Don't use the "Direct connection" string: it's
     IPv6-only and Render can't reach it.
   - **Storage key** (optional): without one, audio is stored in the database.
     To use Supabase Storage, set `SUPABASE_URL` (`https://<ref>.supabase.co`)
     and `SUPABASE_SERVICE_KEY` (Project Settings → API keys → `service_role`
     or `sb_secret_…`). The `eos-songs` bucket is created on first boot.
   - **Sharing a Supabase project with another app** (e.g. metro-rush) is
     fine. Every table, index and the storage bucket here is prefixed
     `eos_` / `eos-`. On boot the app turns on row-level security for its own
     tables, so Supabase's auto-generated REST API can't read them. The app
     itself connects as the table owner and isn't affected.
2. **Render**: New → **Blueprint** → select this repo. `render.yaml` defines
   one Docker web service. Fill in `DATABASE_URL` (use the **Transaction
   pooler**, port 6543) and `ADMIN_PIN`. Add `SUPABASE_URL` and
   `SUPABASE_SERVICE_KEY` under Environment only if you want Storage.
3. **Region**: pick **Singapore**. It's the closest Render region to both
   Taiwan and Supabase's Tokyo region, and every database query and phone
   message pays that distance. The default (Oregon) makes everything
   noticeably slower. The region can't be changed later: to move, create a
   new service and delete the old one.
4. Keep it at **one instance**. The WebSocket hub and the buzz window live in
   memory. The `free` plan works but sleeps after 15 minutes idle, so open
   the site a few minutes before the event starts, or use `starter`.

## Adding another game

Players, teams, the scoreboard, the WebSocket, clock sync and the fair buzzer
are all shared. A new game needs only:

**Backend** — `backend/games/<key>/`
- A `GameModule` subclass (see `games/base.py`) implementing
  `public_state()` (what the projector and phones see; must not leak
  answers), `admin_state()`, optionally `handle_ws()` for phone messages and
  `reset()`.
- Optional `schema.sql` (prefix its tables `eos_<game>_`, e.g. `eos_sg_` for
  sing_guess, so they can't collide with other apps in a shared database) and an
  `admin_router`, mounted at `/api/admin/games/<key>`.
- Award points **only** through `core.scores.award(team_id, key, points, ...)`.
  That's what puts them on the shared scoreboard, with a per-game breakdown.
- Call `core.state.broadcast()` after changing anything.
- Data only some players may see (e.g. 你畫我猜's word) goes in
  `private_states()`, never in `public_state()`.
- Register the instance in `games/__init__.py`.
- A buzz-based game can reuse `core/buzzer.py` (`normalize_buzz_ts`,
  `BuzzCollector`) and the frontend `BuzzButton`.

**Frontend** — `frontend/src/games/<key>/`
- `DisplayView`, `PlayerView` and `AdminPanel` components (props in
  `games/types.ts`).
- Register them in `games/registry.tsx` under the same key.

The host switches what the projector and phones show from **總覽** (大廳 /
any game / 🏆 頒獎台).

## Project layout

```
backend/
  main.py, config.py, db.py, auth.py, migrate.py, storage.py (db / Supabase / disk), schema.sql
  core/        hub.py (WebSocket hub) · state.py (snapshots + broadcast)
               scores.py (shared scoreboard) · buzzer.py (fair buzz) · clock.py
  routers/     public.py (state, join) · admin.py (teams, players, scores, resets) · realtime.py (/ws) · media.py (/media)
  games/       base.py · __init__.py (registry) · draw_guess/ · sing_guess/ (each: schema, engine, router)
frontend/src/
  pages/       DisplayPage · PlayerPage · AdminPage · QrPage
  admin/       Overview (screen switch, scoreboard, adjustments) · TeamsPlayers
  lib/         live.ts (socket + snapshots) · clock.ts (clock sync) · sfx.ts · youtube.ts
  components/  BuzzButton · Scoreboard · Podium · YouTubePlayer · JoinQR …
  games/       registry.tsx · types.ts · drawGuess/ · singGuess/
scripts/e2e_draw_guess.py · e2e_sing_guess.py · load_test.py
```
