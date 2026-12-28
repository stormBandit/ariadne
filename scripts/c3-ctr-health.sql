-- C3 CTR Health: adds the new table to an existing database (run
-- scripts/c2-oauth.sql first). Safe to re-run. A fresh database only needs
-- schema.sql.

CREATE TABLE IF NOT EXISTS ctr_dismissed (
  user_id      TEXT NOT NULL DEFAULT 'dalton',
  video_id     TEXT NOT NULL REFERENCES youtube_videos(video_id) ON DELETE CASCADE,
  dismissed_at TEXT DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, video_id)
);
