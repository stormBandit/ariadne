-- Batched YouTube sync: adds the table that records when each video was last
-- checked, to an already-provisioned database. Safe to re-run. A fresh database
-- only needs schema.sql, which repeats this statement.

-- When the YouTube sync last re-checked each video. One run can only check a
-- batch (Workers Free subrequest limit), so it takes the oldest-checked first.
-- No row means never checked. Its own table so existing databases can add it
-- with a re-runnable script (scripts/sync-batching.sql).
CREATE TABLE IF NOT EXISTS video_sync_checks (
  video_id   TEXT PRIMARY KEY REFERENCES youtube_videos(video_id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL DEFAULT 'dalton',
  checked_at TEXT NOT NULL
);
