CREATE TABLE youtube_videos (
  video_id      TEXT PRIMARY KEY,     -- YouTube's own video ID, e.g. 'Xnk2Budn0zA'
  user_id TEXT NOT NULL DEFAULT 'dalton',
  title         TEXT NOT NULL,
  source_url    TEXT,                 -- original URL (e.g. the YouTube video URL)
  publish_date  TEXT,
  status        TEXT DEFAULT 'draft', -- 'draft', 'scheduled', 'live'
  video_type    TEXT NOT NULL DEFAULT 'video', -- 'video', 'short'
  thumbnail_url TEXT,                 -- current live thumbnail, synced from YouTube Data API
  created_at    TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE links (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL DEFAULT 'dalton',
  content_id  TEXT REFERENCES youtube_videos(video_id) ON DELETE CASCADE,
  type        TEXT NOT NULL, -- 'openinapp' (legacy, no longer creatable in the UI), 'creatorurls', 'affiliate', 'other'
  label       TEXT,
  url         TEXT NOT NULL,
  created_at  TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE messages (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL DEFAULT 'dalton',
  content_id    TEXT REFERENCES youtube_videos(video_id) ON DELETE CASCADE,
  platform      TEXT,         -- 'instagram', 'facebook', 'tiktok', etc.
  trigger_word  TEXT,         -- word someone DMs to trigger automation
  message_body  TEXT NOT NULL,
  created_at    TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE keywords (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL DEFAULT 'dalton',
  content_id     TEXT REFERENCES youtube_videos(video_id) ON DELETE CASCADE,
  keyword        TEXT NOT NULL,
  weighted_score INTEGER, -- TubeBuddy "weighted overall score", out of 100
  search_volume  TEXT CHECK (search_volume IS NULL OR search_volume IN ('Poor', 'Fair', 'Good', 'Great', 'Excellent')),
  created_at     TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE tests (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL DEFAULT 'dalton',
  content_id  TEXT REFERENCES youtube_videos(video_id) ON DELETE CASCADE,
  test_type   TEXT NOT NULL,                       -- 'title', 'thumbnail'
  status      TEXT NOT NULL DEFAULT 'inconclusive', -- 'conclusive', 'inconclusive'
  start_date  TEXT,
  end_date    TEXT,
  notes       TEXT,
  created_at  TEXT DEFAULT CURRENT_TIMESTAMP,
  -- Set by the test log (src/testlog.ts); NULL on tests logged from a video page.
  source        TEXT, -- 'youtube', 'thumbnailtest', 'tubebuddy', 'vidiq', 'other'
  winner_traits TEXT  -- comma-separated tags for why the winner won
);

CREATE TABLE test_variants (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL DEFAULT 'dalton',
  test_id           INTEGER REFERENCES tests(id) ON DELETE CASCADE,
  value             TEXT NOT NULL, -- title text, or thumbnail description/URL
  watch_time_share  REAL,          -- percentage, e.g. 62.0; null if inconclusive
  created_at        TEXT DEFAULT CURRENT_TIMESTAMP
);

-- Auto-detected title/thumbnail changes, written by the YouTube sync when it
-- notices the live title or thumbnail_url differs from what's stored. Separate
-- from `tests`, which tracks intentional, manually-logged A/B experiments.
CREATE TABLE content_changelog (
  id                        INTEGER PRIMARY KEY AUTOINCREMENT,
  video_id                  TEXT REFERENCES youtube_videos(video_id) ON DELETE CASCADE,
  user_id                   TEXT NOT NULL DEFAULT 'dalton',
  changed_at                TEXT NOT NULL,
  change_type               TEXT NOT NULL CHECK (change_type IN ('title', 'thumbnail')),
  old_value                 TEXT,
  new_value                 TEXT,
  -- CTR/watch-duration fields: all NULL until Phase 3 OAuth is connected.
  -- ctr_before/avg_view_duration_before = the 28 days leading up to the detected change.
  -- ctr_after/avg_view_duration_after = the 28 days starting ~2 weeks post-change; stays
  -- NULL until the threshold is met (2 weeks elapsed + 500 impressions after).
  ctr_before                REAL,
  impressions_before        INTEGER,
  avg_view_duration_before  INTEGER,  -- seconds
  ctr_after                 REAL,
  impressions_after         INTEGER,
  avg_view_duration_after   INTEGER,  -- seconds
  created_at                TEXT DEFAULT CURRENT_TIMESTAMP
);

-- Latest known thumbnail per video, used by the YouTube sync to detect
-- thumbnail changes. YouTube serves a replaced thumbnail at the same URL, so
-- youtube_videos.thumbnail_url can't reveal a change — the sync hashes the
-- image bytes instead. `snapshot` is the image itself (mqdefault, as a data
-- URL), kept because the old image disappears from YouTube's CDN once it's
-- replaced; it becomes a changelog row's old_value when the next change lands.
-- Kept out of youtube_videos so GET /api/content's `v.*` doesn't ship ~25KB
-- of image data per row.
CREATE TABLE video_thumbnails (
  video_id    TEXT PRIMARY KEY REFERENCES youtube_videos(video_id) ON DELETE CASCADE,
  user_id TEXT NOT NULL DEFAULT 'dalton',
  image_hash  TEXT NOT NULL,  -- SHA-256 hex of the image bytes
  snapshot    TEXT NOT NULL,  -- data:image/jpeg;base64,...
  updated_at  TEXT NOT NULL
);

-- When the YouTube sync last re-checked each video. One run can only check a
-- batch (Workers Free subrequest limit), so it takes the oldest-checked first.
-- No row means never checked. Its own table so existing databases can add it
-- with a re-runnable script (scripts/sync-batching.sql).
CREATE TABLE IF NOT EXISTS video_sync_checks (
  video_id   TEXT PRIMARY KEY REFERENCES youtube_videos(video_id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL DEFAULT 'dalton',
  checked_at TEXT NOT NULL
);

-- Every table carries user_id (see src/tenant.ts) and every query filters on it.
CREATE INDEX IF NOT EXISTS idx_youtube_videos_user ON youtube_videos (user_id, publish_date);
CREATE INDEX IF NOT EXISTS idx_links_content ON links (content_id, user_id);
CREATE INDEX IF NOT EXISTS idx_messages_content ON messages (content_id, user_id);
CREATE INDEX IF NOT EXISTS idx_keywords_content ON keywords (content_id, user_id);
CREATE INDEX IF NOT EXISTS idx_tests_content ON tests (content_id, user_id, test_type);
CREATE INDEX IF NOT EXISTS idx_test_variants_test ON test_variants (test_id);
CREATE INDEX IF NOT EXISTS idx_content_changelog_video ON content_changelog (video_id, user_id);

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

-- Sign-in and analytics (PLAN.md C2). These statements are repeated in
-- scripts/c2-oauth.sql.
-- Created only when someone signs in. user_id is 'dalton' for OWNER_EMAIL.
CREATE TABLE IF NOT EXISTS users (
  user_id       TEXT PRIMARY KEY,
  google_sub    TEXT NOT NULL UNIQUE, -- Google's stable account id
  email         TEXT NOT NULL,
  created_at    TEXT DEFAULT CURRENT_TIMESTAMP,
  last_login_at TEXT
);

-- Only a hash of the cookie value is stored.
CREATE TABLE IF NOT EXISTS sessions (
  id_hash    TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS youtube_connections (
  user_id             TEXT PRIMARY KEY,
  channel_id          TEXT NOT NULL,
  channel_title       TEXT NOT NULL,
  uploads_playlist_id TEXT NOT NULL,
  refresh_token       TEXT NOT NULL, -- AES-GCM sealed with TOKEN_ENC_KEY
  status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reconnect')),
  backfill_done       INTEGER NOT NULL DEFAULT 0,
  backfill_page_token TEXT,
  reach_job_id        TEXT,
  connected_at        TEXT NOT NULL,
  last_synced_at      TEXT,
  last_error          TEXT
);

-- One row per video per window end date; windows are 28 days. NULL means
-- YouTube reported nothing, which is not the same as 0.
CREATE TABLE IF NOT EXISTS analytics_snapshots (
  id                        INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id                   TEXT NOT NULL DEFAULT 'dalton',
  video_id                  TEXT NOT NULL REFERENCES youtube_videos(video_id) ON DELETE CASCADE,
  snapshotted_at            TEXT NOT NULL,
  period_start              TEXT NOT NULL,
  period_end                TEXT NOT NULL,
  impressions               INTEGER,
  ctr                       REAL,    -- fraction: 0.052 = 5.2%
  views                     INTEGER,
  watch_time_hours          REAL,
  avg_view_duration_seconds INTEGER,
  subscriber_change         INTEGER, -- gained minus lost
  reach_days                INTEGER NOT NULL DEFAULT 0, -- days of impression data in the window
  UNIQUE (user_id, video_id, period_end)
);

CREATE TABLE IF NOT EXISTS channel_snapshots (
  id                        INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id                   TEXT NOT NULL DEFAULT 'dalton',
  snapshotted_at            TEXT NOT NULL,
  period_start              TEXT NOT NULL,
  period_end                TEXT NOT NULL,
  avg_ctr                   REAL,    -- total clicks / total impressions
  impressions               INTEGER,
  views                     INTEGER,
  watch_time_hours          REAL,
  avg_view_duration_seconds INTEGER,
  subscriber_change         INTEGER,
  reach_days                INTEGER NOT NULL DEFAULT 0,
  UNIQUE (user_id, period_end)
);

-- Daily impressions from the Reporting API, which only keeps its reports for
-- 30-60 days. clicks = impressions * CTR, so any date range can be summed.
CREATE TABLE IF NOT EXISTS reach_daily (
  user_id     TEXT NOT NULL,
  date        TEXT NOT NULL,
  video_id    TEXT NOT NULL,
  impressions INTEGER NOT NULL,
  clicks      REAL NOT NULL,
  PRIMARY KEY (user_id, date, video_id)
);

CREATE TABLE IF NOT EXISTS reach_reports (
  user_id     TEXT NOT NULL,
  report_id   TEXT NOT NULL,
  report_date TEXT NOT NULL,
  create_time TEXT NOT NULL,
  PRIMARY KEY (user_id, report_id)
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);

-- CTR Health (PLAN.md C3): videos you've decided not to change. Repeated in
-- scripts/c3-ctr-health.sql.
CREATE TABLE IF NOT EXISTS ctr_dismissed (
  user_id      TEXT NOT NULL DEFAULT 'dalton',
  video_id     TEXT NOT NULL REFERENCES youtube_videos(video_id) ON DELETE CASCADE,
  dismissed_at TEXT DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, video_id)
);
