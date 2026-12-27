-- P1 Vlog Planner: adds the planner tables and the default template to an
-- already-provisioned database (run scripts/c1-tenancy.sql first if it predates
-- multi-tenancy). Safe to re-run. A fresh database only needs schema.sql.

-- Vlog Planner (PLAN.md "Phase P"). `videos` is the pre-publish lifecycle
-- record, kept apart from youtube_videos because a plan exists before any
-- YouTube ID does. These statements are repeated in scripts/p1-planner.sql.
CREATE TABLE IF NOT EXISTS videos (
  id                 TEXT PRIMARY KEY,   -- generated id, not a YouTube id
  user_id            TEXT NOT NULL DEFAULT 'dalton',
  working_title      TEXT NOT NULL,
  status             TEXT NOT NULL DEFAULT 'idea' CHECK (status IN
                       ('idea', 'planning', 'filming', 'editing', 'scheduled', 'live', 'archived')),
  sequence_pos       REAL NOT NULL,      -- fractional ordering, so a move is normally a one-row write
  location           TEXT,
  region             TEXT,
  one_line_idea      TEXT,
  storyline_1        TEXT,
  storyline_2        TEXT,
  audience_note      TEXT,
  target_length_sec  INTEGER,
  target_post_date   TEXT,               -- kept separate from actual_live_date, never overwritten by it
  actual_live_date   TEXT,
  disclosure_flag    INTEGER NOT NULL DEFAULT 0, -- comped or sponsored stops
  youtube_video_id   TEXT UNIQUE REFERENCES youtube_videos(video_id) ON DELETE SET NULL,
  plan_json          TEXT NOT NULL DEFAULT '{}', -- the plan document, never selected by list queries
  plan_version       INTEGER NOT NULL DEFAULT 1, -- optimistic concurrency for the document
  created_at         TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at         TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS plan_title_variants (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id           TEXT NOT NULL DEFAULT 'dalton',
  video_id          TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  text              TEXT NOT NULL,
  position          INTEGER NOT NULL DEFAULT 0,
  is_test_candidate INTEGER NOT NULL DEFAULT 0,
  is_winner         INTEGER NOT NULL DEFAULT 0
);

-- Deliberately separate from `keywords`, which hangs off a YouTube video.
CREATE TABLE IF NOT EXISTS plan_keywords (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     TEXT NOT NULL DEFAULT 'dalton',
  video_id    TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  keyword     TEXT NOT NULL,
  score       INTEGER,
  volume      TEXT,
  competition TEXT,
  notes       TEXT,
  is_anchor   INTEGER NOT NULL DEFAULT 0
);

-- Images live here, not on `videos`, so list queries never load them.
CREATE TABLE IF NOT EXISTS plan_thumbnail_concepts (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id           TEXT NOT NULL DEFAULT 'dalton',
  video_id          TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  image_data        TEXT,   -- base64 data URL, about 50 KB at most
  overlay_text      TEXT,
  has_faces         INTEGER NOT NULL DEFAULT 0,
  has_text_or_arrow INTEGER NOT NULL DEFAULT 0,
  has_clear_subject INTEGER NOT NULL DEFAULT 0,
  is_test_candidate INTEGER NOT NULL DEFAULT 0
);

-- A NULL user_id is a global template: visible to everyone, writable by no one.
CREATE TABLE IF NOT EXISTS plan_templates (
  id             TEXT PRIMARY KEY,
  user_id        TEXT,
  name           TEXT NOT NULL,
  structure_json TEXT NOT NULL -- a plan document without item ids
);

CREATE INDEX IF NOT EXISTS idx_videos_user_status ON videos (user_id, status);
CREATE INDEX IF NOT EXISTS idx_videos_user_sequence ON videos (user_id, sequence_pos);
CREATE INDEX IF NOT EXISTS idx_plan_title_variants_video ON plan_title_variants (video_id, user_id);
CREATE INDEX IF NOT EXISTS idx_plan_keywords_video ON plan_keywords (video_id, user_id);
CREATE INDEX IF NOT EXISTS idx_plan_thumbnail_concepts_video ON plan_thumbnail_concepts (video_id, user_id);
CREATE INDEX IF NOT EXISTS idx_plan_templates_user ON plan_templates (user_id);

-- The default template. OR REPLACE so re-running the upgrade script picks up
-- edits to it. Plans already created from it keep their own copy.
INSERT OR REPLACE INTO plan_templates (id, user_id, name, structure_json) VALUES ('default', NULL, 'Default vlog plan', '{"schema":1,"hook_beats":[{"label":"0-7s confirm the click","script":"","shot_note":""},{"label":"7-25s establish and make it personal","script":"","shot_note":""},{"label":"25-30s open loop","script":"","shot_note":""}],"sections":[{"name":"Setup","target_sec":0,"transition_note":"","talking_points":[{"text":"Storyline 1: the surface mission","checked":false,"checked_at":null},{"text":"Storyline 2: why it matters to you","checked":false,"checked_at":null}],"shots":[{"kind":"vlog","text":"Thumbnail frame","must_get":true,"role":"thumbnail_frame","checked":false,"checked_at":null},{"kind":"broll","text":"Establishing shot of the location","must_get":false,"role":null,"checked":false,"checked_at":null}]},{"name":"First stop","target_sec":0,"transition_note":"","talking_points":[],"shots":[]},{"name":"Second stop","target_sec":0,"transition_note":"","talking_points":[],"shots":[]},{"name":"Payoff","target_sec":0,"transition_note":"","talking_points":[],"shots":[{"kind":"vlog","text":"Payoff reaction","must_get":true,"role":"payoff_reaction","checked":false,"checked_at":null}]},{"name":"Outro","target_sec":0,"transition_note":"","talking_points":[{"text":"Ask viewers a question","checked":false,"checked_at":null},{"text":"Tease the next video","checked":false,"checked_at":null}],"shots":[]}],"prepublish":[{"text":"Title front-loads the hook","checked":false},{"text":"Thumbnail has faces, text or an arrow, and a clear subject","checked":false},{"text":"Length is in the target range","checked":false},{"text":"Chapters and description added","checked":false},{"text":"Payoff lands","checked":false},{"text":"Disclosure done (spoken, description and paid-promotion toggle) if comped or sponsored","checked":false},{"text":"Outro asks a question and teases the next video","checked":false},{"text":"Logged after upload","checked":false}],"description_draft":"","tags":[]}');
