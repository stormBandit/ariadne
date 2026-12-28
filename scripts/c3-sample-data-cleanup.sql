-- Removes everything scripts/c3-sample-data.sql added, and nothing else.
DELETE FROM ctr_dismissed WHERE video_id LIKE 'sample-ctr-%';
DELETE FROM analytics_snapshots WHERE video_id LIKE 'sample-ctr-%';
DELETE FROM reach_daily WHERE video_id LIKE 'sample-ctr-%';
DELETE FROM youtube_videos WHERE video_id LIKE 'sample-ctr-%';
