-- Platform schema (shared by every game). Idempotent: runs on every boot.
-- Each game module has its own schema.sql under games/<key>/.
--
-- Every table is prefixed (eos_ here, sg_ for 你唱我猜 …) so this app can share
-- a Postgres database — e.g. one Supabase project — with other apps that have
-- their own `teams` / `admin_sessions` tables.

-- One-off upgrade for databases created before the eos_ prefix. Guarded by
-- `event_state`, which only this app ever created, so another app's `teams`
-- table is never touched.
DO $$
BEGIN
    IF to_regclass('event_state') IS NOT NULL AND to_regclass('eos_event_state') IS NULL THEN
        ALTER TABLE event_state RENAME TO eos_event_state;
        ALTER TABLE teams RENAME TO eos_teams;
        ALTER TABLE players RENAME TO eos_players;
        ALTER TABLE score_events RENAME TO eos_score_events;
        ALTER TABLE admin_sessions RENAME TO eos_admin_sessions;
        ALTER INDEX IF EXISTS idx_teams_name RENAME TO idx_eos_teams_name;
        ALTER INDEX IF EXISTS idx_players_name RENAME TO idx_eos_players_name;
        ALTER INDEX IF EXISTS idx_score_events_game_ref RENAME TO idx_eos_score_events_game_ref;
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS eos_event_state (
    id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    event_title TEXT NOT NULL DEFAULT '期末遊戲大會',
    -- Which game the display + player phones are currently showing.
    -- NULL => lobby (join QR code + scoreboard).
    active_game TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Address phones use to join (shown under the QR code). '' => PUBLIC_URL env,
-- else the display's own address.
ALTER TABLE eos_event_state ADD COLUMN IF NOT EXISTS join_url TEXT NOT NULL DEFAULT '';
-- 'combined': one total across all games. 'separate': each game has its own
-- scoreboard and ranking (the projector/phones show the current game's).
ALTER TABLE eos_event_state ADD COLUMN IF NOT EXISTS score_mode TEXT NOT NULL DEFAULT 'combined'
    CHECK (score_mode IN ('combined', 'separate'));
INSERT INTO eos_event_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS eos_teams (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#3b82f6',
    sort_order INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_eos_teams_name ON eos_teams (lower(name));

CREATE TABLE IF NOT EXISTS eos_players (
    id SERIAL PRIMARY KEY,
    token TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    team_id INT NOT NULL REFERENCES eos_teams(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Names must be recognisable, so no two players may share one.
CREATE UNIQUE INDEX IF NOT EXISTS idx_eos_players_name ON eos_players (lower(name));

-- The shared scoreboard: every point any game awards is one row here.
-- game_key = the game module's key ('manual' for admin adjustments);
-- ref = a game-defined handle (e.g. 'round:12') so a game can retract
-- exactly the points it gave.
CREATE TABLE IF NOT EXISTS eos_score_events (
    id BIGSERIAL PRIMARY KEY,
    team_id INT NOT NULL REFERENCES eos_teams(id) ON DELETE CASCADE,
    game_key TEXT NOT NULL,
    ref TEXT,
    points INT NOT NULL,
    reason TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_eos_score_events_game_ref ON eos_score_events (game_key, ref);

CREATE TABLE IF NOT EXISTS eos_admin_sessions (
    token TEXT PRIMARY KEY,
    expires_at TIMESTAMPTZ NOT NULL
);

-- Uploaded files (song audio) when Supabase Storage isn't configured, so the
-- app needs nothing but DATABASE_URL. EXTERNAL storage = no pointless
-- compression of already-compressed audio, and cheap substring() for HTTP
-- range requests.
CREATE TABLE IF NOT EXISTS eos_media (
    path TEXT PRIMARY KEY,
    mime TEXT NOT NULL,
    size INT NOT NULL,
    data BYTEA NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE eos_media ALTER COLUMN data SET STORAGE EXTERNAL;
