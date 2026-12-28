// CTR Health (PLAN.md "CTR Health Dashboard"): ranks videos by the clicks they
// would have had at the channel's average click-through rate. Reads only what
// the analytics sync already stored; no external calls.
//
// CTRs are fractions. NULL (or no rows) means no data, never zero.

import { Hono } from 'hono';
import type { Tenant, TenantEnv } from './tenant';

// A CTR under this share of the channel average is "well below" it.
export const WELL_BELOW_RATIO = 0.8;
export const DEFAULT_DAYS = 28;
export const DEFAULT_MIN_IMPRESSIONS = 1000;

export type Level = 'well_below' | 'slightly_below' | 'at_or_above';

export function levelFor(ctr: number, average: number): Level {
  // The tolerance keeps float rounding from marking an exactly-average video.
  if (ctr >= average - 1e-9) return 'at_or_above';
  return ctr < average * WELL_BELOW_RATIO - 1e-9 ? 'well_below' : 'slightly_below';
}

interface VideoRow {
  video_id: string;
  title: string;
  video_type: string;
  thumbnail_url: string | null;
  publish_date: string | null;
  impressions: number | null;
  clicks: number | null;
  dismissed: number;
  snapshot_start: string | null;
  snapshot_end: string | null;
  views: number | null;
  watch_time_hours: number | null;
  avg_view_duration_seconds: number | null;
  subscriber_change: number | null;
}

const isDate = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(value)) &&
  new Date(value).toISOString().slice(0, 10) === value;

const daysBefore = (date: string, days: number) =>
  new Date(Date.parse(date) - days * 86_400_000).toISOString().slice(0, 10);

type CtrEnv = { Bindings: TenantEnv; Variables: { tenant: Tenant } };

// Mounted under /api/ctr-health, so the session and cross-site checks have
// already run.
export const ctrHealth = new Hono<CtrEnv>();

// ?from&to (YYYY-MM-DD, either optional) or ?days=<n>|all, counted back from
// the newest day with data. ?type=all|video|short. ?min=<impressions>.
ctrHealth.get('/', async (c) => {
  const { userId } = c.var.tenant;
  const query = c.req.query();
  const type = query.type || 'all';
  if (!['all', 'video', 'short'].includes(type)) return c.json({ error: 'type must be all, video or short' }, 400);
  const min = query.min ? Number(query.min) : DEFAULT_MIN_IMPRESSIONS;
  if (!Number.isInteger(min) || min < 0) return c.json({ error: 'min must be a whole number, 0 or more' }, 400);
  for (const key of ['from', 'to'] as const) {
    if (query[key] && !isDate(query[key])) return c.json({ error: `${key} must be a date (YYYY-MM-DD)` }, 400);
  }
  if (query.from && query.to && query.from > query.to) {
    return c.json({ error: 'the start date is after the end date' }, 400);
  }
  const days = query.days || String(DEFAULT_DAYS);
  if (days !== 'all' && !/^[1-9]\d{0,3}$/.test(days)) return c.json({ error: 'days must be a number or all' }, 400);

  const bounds = await c.env.DB.prepare(
    'SELECT MIN(date) AS first, MAX(date) AS last FROM reach_daily WHERE user_id = ?'
  )
    .bind(userId)
    .first<{ first: string | null; last: string | null }>();
  const empty = {
    from: null,
    to: null,
    latest_date: bounds?.last ?? null,
    data_days: 0,
    channel_avg_ctr: null,
    min_impressions: min,
    below_threshold: 0,
    no_data: 0,
    rows: [],
  };
  if (!bounds?.first || !bounds.last) return c.json(empty);

  let from: string;
  let to: string;
  if (query.from || query.to) {
    from = query.from || bounds.first;
    to = query.to || bounds.last;
  } else {
    to = bounds.last;
    from = days === 'all' ? bounds.first : daysBefore(to, Number(days) - 1);
  }

  // Every video YouTube reported, whatever the filters below say, so the
  // baseline doesn't move when you filter the list.
  const channel = await c.env.DB.prepare(
    `SELECT COUNT(DISTINCT date) AS data_days, SUM(impressions) AS impressions, SUM(clicks) AS clicks
     FROM reach_daily WHERE user_id = ? AND date BETWEEN ? AND ?`
  )
    .bind(userId, from, to)
    .first<{ data_days: number; impressions: number | null; clicks: number | null }>();
  const average = channel?.impressions ? (channel.clicks ?? 0) / channel.impressions : null;

  const { results } = await c.env.DB.prepare(
    `SELECT v.video_id, v.title, v.video_type, v.thumbnail_url, v.publish_date,
            r.impressions, r.clicks, d.video_id IS NOT NULL AS dismissed,
            s.period_start AS snapshot_start, s.period_end AS snapshot_end, s.views, s.watch_time_hours,
            s.avg_view_duration_seconds, s.subscriber_change
     FROM youtube_videos v
     LEFT JOIN (SELECT video_id, SUM(impressions) AS impressions, SUM(clicks) AS clicks
                FROM reach_daily WHERE user_id = ?1 AND date BETWEEN ?2 AND ?3 GROUP BY video_id) r
       ON r.video_id = v.video_id
     LEFT JOIN ctr_dismissed d ON d.video_id = v.video_id AND d.user_id = ?1
     LEFT JOIN analytics_snapshots s ON s.user_id = ?1 AND s.video_id = v.video_id AND s.period_end =
       (SELECT MAX(period_end) FROM analytics_snapshots WHERE user_id = ?1 AND video_id = v.video_id)
     WHERE v.user_id = ?1 AND (?4 = 'all' OR v.video_type = ?4)`
  )
    .bind(userId, from, to, type)
    .all<VideoRow>();

  let noData = 0;
  let belowThreshold = 0;
  const rows = [];
  for (const video of results) {
    const { impressions, clicks, dismissed, snapshot_start, snapshot_end } = video;
    if (!impressions || average === null) {
      noData++;
      continue;
    }
    if (impressions < min) {
      belowThreshold++;
      continue;
    }
    const ctr = (clicks ?? 0) / impressions;
    rows.push({
      video_id: video.video_id,
      title: video.title,
      video_type: video.video_type,
      thumbnail_url: video.thumbnail_url,
      publish_date: video.publish_date,
      impressions,
      ctr,
      missed_clicks: impressions * (average - ctr),
      level: levelFor(ctr, average),
      dismissed: Boolean(dismissed),
      // The latest 28-day snapshot, which does not follow the date filter.
      snapshot: snapshot_end
        ? {
            period_start: snapshot_start,
            period_end: snapshot_end,
            views: video.views,
            watch_time_hours: video.watch_time_hours,
            avg_view_duration_seconds: video.avg_view_duration_seconds,
            subscriber_change: video.subscriber_change,
          }
        : null,
    });
  }
  rows.sort((a, b) => b.missed_clicks - a.missed_clicks);

  return c.json({
    ...empty,
    from,
    to,
    data_days: channel?.data_days ?? 0,
    channel_avg_ctr: average,
    below_threshold: belowThreshold,
    no_data: noData,
    rows,
  });
});

// Dismissed: "I've decided not to change this one". Both calls can be repeated.
ctrHealth.on(['PUT', 'DELETE'], '/dismissed/:videoId', async (c) => {
  const { userId } = c.var.tenant;
  const videoId = c.req.param('videoId');
  const owned = await c.env.DB.prepare('SELECT 1 FROM youtube_videos WHERE video_id = ? AND user_id = ?')
    .bind(videoId, userId)
    .first();
  if (!owned) return c.json({ error: 'not found' }, 404);
  const dismissed = c.req.method === 'PUT';
  await c.env.DB.prepare(
    dismissed
      ? 'INSERT OR IGNORE INTO ctr_dismissed (user_id, video_id) VALUES (?, ?)'
      : 'DELETE FROM ctr_dismissed WHERE user_id = ? AND video_id = ?'
  )
    .bind(userId, videoId)
    .run();
  return c.json({ video_id: videoId, dismissed });
});
