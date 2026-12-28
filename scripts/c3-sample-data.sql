-- MADE-UP DATA for trying out CTR Health. Local database only: never run it
-- with --remote. Every row it adds has a video id starting 'sample-ctr-', and
-- scripts/c3-sample-data-cleanup.sql removes all of them. Safe to re-run.

-- Grey placeholder thumbnails, so the pages don't ask YouTube for fake videos.
INSERT OR IGNORE INTO youtube_videos
  (user_id, video_id, title, publish_date, status, video_type, thumbnail_url)
SELECT 'dalton', column1, column2, date('now', '-120 days'), 'live', column3,
       'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2216%22 height=%229%22%3E%3Crect width=%2216%22 height=%229%22 fill=%22%23556%22/%3E%3C/svg%3E'
FROM (VALUES
  ('sample-ctr-01', 'SAMPLE: Lighthouse road trip', 'video'),
  ('sample-ctr-02', 'SAMPLE: We tried every bakery in one town', 'video'),
  ('sample-ctr-03', 'SAMPLE: Camping in the rain', 'video'),
  ('sample-ctr-04', 'SAMPLE: Ferry day with a very long title that has to wrap onto a second line on a phone', 'video'),
  ('sample-ctr-05', 'SAMPLE: Night market food crawl', 'video'),
  ('sample-ctr-06', 'SAMPLE: The waterfall hike', 'video'),
  ('sample-ctr-07', 'SAMPLE: Lobster roll taste test', 'short'),
  ('sample-ctr-08', 'SAMPLE: Van breakfast', 'short'),
  ('sample-ctr-09', 'SAMPLE: Barely shown video', 'video'),
  ('sample-ctr-10', 'SAMPLE: No impression data yet', 'video')
);

-- 90 days of impressions, ending 3 days ago like the real reports.
-- column2 = impressions per day, column3 = CTR as a fraction. Older days get a
-- slightly higher CTR, so changing the period changes the numbers.
INSERT OR REPLACE INTO reach_daily (user_id, date, video_id, impressions, clicks)
WITH RECURSIVE days(n) AS (SELECT 3 UNION ALL SELECT n + 1 FROM days WHERE n < 92)
SELECT 'dalton', date('now', '-' || days.n || ' days'), s.column1, s.column2,
       s.column2 * s.column3 * CASE WHEN days.n > 30 THEN 1.1 ELSE 1.0 END
FROM days, (VALUES
  ('sample-ctr-01', 900, 0.021),
  ('sample-ctr-02', 600, 0.072),
  ('sample-ctr-03', 400, 0.029),
  ('sample-ctr-04', 500, 0.038),
  ('sample-ctr-05', 350, 0.047),
  ('sample-ctr-06', 300, 0.061),
  ('sample-ctr-07', 200, 0.031),
  ('sample-ctr-08', 120, 0.064),
  ('sample-ctr-09', 10, 0.040)
) AS s;

-- The latest 28-day snapshot. NULL means YouTube reported nothing.
INSERT OR REPLACE INTO analytics_snapshots
  (user_id, video_id, snapshotted_at, period_start, period_end, views, watch_time_hours,
   avg_view_duration_seconds, subscriber_change)
SELECT 'dalton', column1, datetime('now'), date('now', '-30 days'), date('now', '-3 days'),
       column2, column3, column4, column5
FROM (VALUES
  ('sample-ctr-01', 820, 92.5, 406, 12),
  ('sample-ctr-02', 1500, 110.0, 264, 25),
  ('sample-ctr-03', 390, 14.1, 130, -2),
  ('sample-ctr-04', 700, 58.3, 300, 4),
  ('sample-ctr-05', 520, NULL, NULL, NULL),
  ('sample-ctr-06', 610, 70.2, 414, 9),
  ('sample-ctr-07', 2400, 13.0, 21, 3),
  ('sample-ctr-09', 15, 0.6, 140, 0)
);
