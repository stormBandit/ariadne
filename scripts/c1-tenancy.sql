-- C1 multi-tenancy: brings an already-provisioned database up to date. Run once.
-- A fresh database only needs schema.sql. content_changelog already had user_id.
-- Existing rows become the default tenant's.
ALTER TABLE youtube_videos ADD COLUMN user_id TEXT NOT NULL DEFAULT 'dalton';
ALTER TABLE links ADD COLUMN user_id TEXT NOT NULL DEFAULT 'dalton';
ALTER TABLE messages ADD COLUMN user_id TEXT NOT NULL DEFAULT 'dalton';
ALTER TABLE keywords ADD COLUMN user_id TEXT NOT NULL DEFAULT 'dalton';
ALTER TABLE tests ADD COLUMN user_id TEXT NOT NULL DEFAULT 'dalton';
ALTER TABLE test_variants ADD COLUMN user_id TEXT NOT NULL DEFAULT 'dalton';
ALTER TABLE video_thumbnails ADD COLUMN user_id TEXT NOT NULL DEFAULT 'dalton';
CREATE INDEX IF NOT EXISTS idx_youtube_videos_user ON youtube_videos (user_id, publish_date);
CREATE INDEX IF NOT EXISTS idx_links_content ON links (content_id, user_id);
CREATE INDEX IF NOT EXISTS idx_messages_content ON messages (content_id, user_id);
CREATE INDEX IF NOT EXISTS idx_keywords_content ON keywords (content_id, user_id);
CREATE INDEX IF NOT EXISTS idx_tests_content ON tests (content_id, user_id, test_type);
CREATE INDEX IF NOT EXISTS idx_test_variants_test ON test_variants (test_id);
CREATE INDEX IF NOT EXISTS idx_content_changelog_video ON content_changelog (video_id, user_id);
