-- C2 sign-in and YouTube analytics: adds the new tables to an existing
-- database. Safe to re-run. A fresh database only needs schema.sql.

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
