-- 你畫我猜 (draw_guess). Tables prefixed eos_dg_. Idempotent.
--
-- Every team gets the same word at the same time. Each team's guesser (who
-- doesn't see the word) types guesses on their phone while teammates draw on
-- a physical whiteboard, one stroke each.

CREATE TABLE IF NOT EXISTS eos_dg_config (
    id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    max_attempts INT NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
    -- Points for a correct guess on attempt 1, 2, 3, …
    attempt_points JSONB NOT NULL DEFAULT '[30, 20, 10]',
    -- Extra points by finishing order among the teams that got it (1st, 2nd, …)
    rank_bonus JSONB NOT NULL DEFAULT '[15, 10, 5]',
    -- 0 = no time limit
    time_limit_sec INT NOT NULL DEFAULT 0 CHECK (time_limit_sec >= 0),
    -- Exact match (ignoring case/spaces/punctuation) against the word or an
    -- alias is judged correct automatically; anything else waits for the host.
    auto_exact BOOLEAN NOT NULL DEFAULT TRUE,
    -- Reveal the word once every team is done: guessed right, used up its
    -- attempts, or was disqualified.
    auto_reveal BOOLEAN NOT NULL DEFAULT TRUE
);
INSERT INTO eos_dg_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS eos_dg_words (
    id SERIAL PRIMARY KEY,
    word TEXT NOT NULL,
    aliases TEXT[] NOT NULL DEFAULT '{}',
    category TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_eos_dg_words_word ON eos_dg_words (lower(word));

CREATE TABLE IF NOT EXISTS eos_dg_questions (
    id SERIAL PRIMARY KEY,
    number INT NOT NULL,
    word_id INT REFERENCES eos_dg_words(id) ON DELETE SET NULL,
    -- Copied, so editing the word bank later doesn't rewrite history.
    word TEXT NOT NULL,
    aliases TEXT[] NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'active', 'revealed')),
    started_at_ms BIGINT,
    ends_at_ms BIGINT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    revealed_at TIMESTAMPTZ
);

-- Per question, per team: who guesses, and whether the team was disqualified.
CREATE TABLE IF NOT EXISTS eos_dg_teams (
    question_id INT NOT NULL REFERENCES eos_dg_questions(id) ON DELETE CASCADE,
    team_id INT NOT NULL REFERENCES eos_teams(id) ON DELETE CASCADE,
    guesser_player_id INT REFERENCES eos_players(id) ON DELETE SET NULL,
    guesser_name TEXT,
    dq BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (question_id, team_id)
);

CREATE TABLE IF NOT EXISTS eos_dg_guesses (
    id SERIAL PRIMARY KEY,
    question_id INT NOT NULL REFERENCES eos_dg_questions(id) ON DELETE CASCADE,
    team_id INT NOT NULL REFERENCES eos_teams(id) ON DELETE CASCADE,
    player_id INT REFERENCES eos_players(id) ON DELETE SET NULL,
    player_name TEXT NOT NULL DEFAULT '',
    text TEXT NOT NULL,
    -- Server arrival time: this, not the judging time, decides speed rank.
    submitted_ms BIGINT NOT NULL,
    verdict TEXT NOT NULL DEFAULT 'pending' CHECK (verdict IN ('pending', 'correct', 'wrong')),
    auto BOOLEAN NOT NULL DEFAULT FALSE,
    by_host BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS idx_eos_dg_guesses_question ON eos_dg_guesses (question_id, team_id);

-- 分類提示: once a question starts, the projector and each guesser's phone
-- show the word's category (from the word bank) as a hint.
ALTER TABLE eos_dg_config ADD COLUMN IF NOT EXISTS category_hint BOOLEAN NOT NULL DEFAULT TRUE;
-- Copied from the word bank like the word (empty for a typed-in word).
ALTER TABLE eos_dg_questions ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT '';
