-- 你唱我猜 (sing_guess). Tables prefixed eos_sg_. Idempotent.

-- One-off upgrade for databases created when these tables were named sg_*.
-- Only runs if all four old tables exist (i.e. they are this app's).
DO $$
BEGIN
    IF to_regclass('sg_songs') IS NOT NULL AND to_regclass('sg_rounds') IS NOT NULL
       AND to_regclass('sg_attempts') IS NOT NULL AND to_regclass('sg_config') IS NOT NULL
       AND to_regclass('eos_sg_songs') IS NULL THEN
        ALTER TABLE sg_config RENAME TO eos_sg_config;
        ALTER TABLE sg_songs RENAME TO eos_sg_songs;
        ALTER TABLE sg_rounds RENAME TO eos_sg_rounds;
        ALTER TABLE sg_attempts RENAME TO eos_sg_attempts;
        ALTER INDEX IF EXISTS idx_sg_attempts_round RENAME TO idx_eos_sg_attempts_round;
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS eos_sg_config (
    id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    scoring_mode TEXT NOT NULL DEFAULT 'difficulty' CHECK (scoring_mode IN ('flat', 'difficulty')),
    flat_points INT NOT NULL DEFAULT 10,
    difficulty_points JSONB NOT NULL DEFAULT '{"1": 10, "2": 15, "3": 20, "4": 25, "5": 30}',
    singer_bonus INT NOT NULL DEFAULT 5,
    -- "所有隊都打錯兩次就直接公佈答案" — the 2 is configurable.
    max_wrong_cycles INT NOT NULL DEFAULT 2 CHECK (max_wrong_cycles >= 1),
    -- What the projector plays on reveal: the YouTube MV, or the cover art +
    -- uploaded audio (guaranteed ad-free).
    reveal_media TEXT NOT NULL DEFAULT 'youtube' CHECK (reveal_media IN ('youtube', 'cover')),
    auto_pause_on_buzz BOOLEAN NOT NULL DEFAULT TRUE
);
-- Who sings: 'team' = the singing team decides among themselves (someone
-- presses 我來唱 on their phone, or the host sets it); 'rotate' = the next
-- player of the team in rotation is assigned automatically.
-- 語言提示: show the song's language once it starts playing.
ALTER TABLE eos_sg_config ADD COLUMN IF NOT EXISTS language_hint BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE eos_sg_config ADD COLUMN IF NOT EXISTS singer_mode TEXT NOT NULL DEFAULT 'team'
    CHECK (singer_mode IN ('team', 'rotate'));
-- Wrong answers: a team that answers wrong can't buzz for
-- wrong_cooldown_sec, and after max_attempts wrong answers it's out for the
-- question. (Replaces the old max_wrong_cycles rule, now unused.)
ALTER TABLE eos_sg_config ADD COLUMN IF NOT EXISTS max_attempts INT NOT NULL DEFAULT 3
    CHECK (max_attempts BETWEEN 1 AND 10);
ALTER TABLE eos_sg_config ADD COLUMN IF NOT EXISTS wrong_cooldown_sec INT NOT NULL DEFAULT 15
    CHECK (wrong_cooldown_sec BETWEEN 0 AND 600);
INSERT INTO eos_sg_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS eos_sg_songs (
    id SERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    artist TEXT NOT NULL DEFAULT '',
    language TEXT NOT NULL DEFAULT '',
    difficulty INT NOT NULL DEFAULT 3 CHECK (difficulty BETWEEN 1 AND 5),
    youtube_id TEXT,
    -- Where YouTube playback starts (headphone fallback + reveal MV).
    video_start_sec REAL NOT NULL DEFAULT 0,
    -- Object path in Supabase Storage (or local media dir).
    audio_path TEXT,
    audio_mime TEXT,
    -- Where the headphone audio starts. Always kept equal to video_start_sec
    -- (the router writes both from one value; see the sync below).
    audio_start_sec REAL NOT NULL DEFAULT 0,
    cover_url TEXT,
    notes TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Where the projector starts playing on reveal (e.g. straight to the
-- chorus). NULL = same start point as during guessing.
ALTER TABLE eos_sg_songs ADD COLUMN IF NOT EXISTS reveal_start_sec REAL CHECK (reveal_start_sec >= 0);
-- The audio file starts where YouTube does (one 起始時間 for both). Songs
-- saved back when they could differ take the YouTube start.
UPDATE eos_sg_songs SET audio_start_sec = video_start_sec WHERE audio_start_sec <> video_start_sec;

CREATE TABLE IF NOT EXISTS eos_sg_rounds (
    id SERIAL PRIMARY KEY,
    number INT NOT NULL,
    song_id INT REFERENCES eos_sg_songs(id) ON DELETE SET NULL,
    singer_team_id INT REFERENCES eos_teams(id) ON DELETE SET NULL,
    singer_player_id INT REFERENCES eos_players(id) ON DELETE SET NULL,
    -- ready -> open <-> judging -> revealed
    status TEXT NOT NULL CHECK (status IN ('ready', 'open', 'judging', 'revealed')),
    opens_at_ms BIGINT,
    buzz_player_id INT,
    buzz_player_name TEXT,
    buzz_team_id INT REFERENCES eos_teams(id) ON DELETE SET NULL,
    winner_team_id INT REFERENCES eos_teams(id) ON DELETE SET NULL,
    winner_player_name TEXT,
    points_awarded INT NOT NULL DEFAULT 0,
    bonus_awarded INT NOT NULL DEFAULT 0,
    reveal_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    revealed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS eos_sg_attempts (
    id SERIAL PRIMARY KEY,
    round_id INT NOT NULL REFERENCES eos_sg_rounds(id) ON DELETE CASCADE,
    team_id INT NOT NULL REFERENCES eos_teams(id) ON DELETE CASCADE,
    player_id INT,
    player_name TEXT NOT NULL DEFAULT '',
    correct BOOLEAN NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_eos_sg_attempts_round ON eos_sg_attempts (round_id);
-- When the verdict was given: server ms, and song-clock ms (see below). The
-- wrong-answer cooldown runs on the song clock.
ALTER TABLE eos_sg_attempts ADD COLUMN IF NOT EXISTS at_ms BIGINT;
ALTER TABLE eos_sg_attempts ADD COLUMN IF NOT EXISTS song_ms BIGINT;

-- Song clock: how much of the song has played with buzzing open. It runs
-- while status = 'open' (from clock_started_ms) and is frozen at song_ms
-- while a buzz is being judged, so time spent on other teams' guesses
-- doesn't count toward anyone's cooldown.
ALTER TABLE eos_sg_rounds ADD COLUMN IF NOT EXISTS song_ms BIGINT NOT NULL DEFAULT 0;
ALTER TABLE eos_sg_rounds ADD COLUMN IF NOT EXISTS clock_started_ms BIGINT;

-- reveal_reason values. 'cheat' = the singer broke the singing rules: the
-- question is skipped and nobody scores. (Replaces the original inline CHECK,
-- whatever name it got — tables renamed from sg_* keep the old name.)
DO $$
DECLARE c text;
BEGIN
    FOR c IN SELECT conname FROM pg_constraint
             WHERE conrelid = 'eos_sg_rounds'::regclass AND contype = 'c'
               AND pg_get_constraintdef(oid) LIKE '%reveal_reason%'
               AND conname <> 'eos_sg_rounds_reveal_reason_v2' LOOP
        EXECUTE format('ALTER TABLE eos_sg_rounds DROP CONSTRAINT %I', c);
    END LOOP;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'eos_sg_rounds_reveal_reason_v2') THEN
        ALTER TABLE eos_sg_rounds ADD CONSTRAINT eos_sg_rounds_reveal_reason_v2
            CHECK (reveal_reason IN ('correct', 'exhausted', 'skipped', 'cheat'));
    END IF;
END $$;
