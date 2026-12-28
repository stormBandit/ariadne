// Pulls YouTube analytics for a connected channel. Work is split into bounded
// steps so one invocation stays well under the 50-subrequest limit; the browser
// (or the daily cron) calls a step until it reports done. Each step is safe to
// repeat.
//
// Where the numbers come from:
//   impressions, CTR: Reporting API reach report channel_reach_basic_a1. The
//     Analytics API has no thumbnail impression metrics.
//   views, watch time, average view duration, subscribers: Analytics API.

import { Hono } from 'hono';
import { tokenContext } from './auth';
import { open } from './crypto';
import { Google, GoogleError, type Report } from './google';
import { authEnabled, authProblems, connectedUsers, readSession, type Tenant, type TenantEnv } from './tenant';
import { resolveVideoUrl } from './youtube';

// Must match the second entry under [triggers] in wrangler.toml. (Not exported
// from index.ts: the runtime rejects non-handler exports from the entry module.)
export const ANALYTICS_CRON = '0 9 * * *';
export const WINDOW_DAYS = 28;
// The Analytics API runs 48-72 hours behind.
const DATA_LAG_DAYS = 3;
// Small enough that the two Shorts-check requests per video stay in budget.
const BACKFILL_PAGE = 15;
const REPORTS_PER_STEP = 10;
const SUBREQUEST_LIMIT = 50;
const BACKFILL_STEP_COST = 34;
const SYNC_STEP_COST = 19;

const METRICS = 'views,estimatedMinutesWatched,averageViewDuration,subscribersGained,subscribersLost';

interface Connection {
  user_id: string;
  channel_title: string;
  uploads_playlist_id: string;
  refresh_token: string;
  status: 'active' | 'reconnect';
  backfill_done: number;
  backfill_page_token: string | null;
  reach_job_id: string | null;
  last_synced_at: string | null;
  last_error: string | null;
}

export interface StepResult {
  done: boolean;
  stage: 'videos' | 'reports' | 'snapshot';
  imported?: number;
  warning?: string;
}

export class SyncError extends Error {
  constructor(
    message: string,
    public status: 409 | 502
  ) {
    super(message);
  }
}

const getConnection = (db: D1Database, userId: string) =>
  db.prepare('SELECT * FROM youtube_connections WHERE user_id = ?').bind(userId).first<Connection>();

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function snapshotWindow(now = Date.now()) {
  const end = now - DATA_LAG_DAYS * 86_400_000;
  return { start: day(end - (WINDOW_DAYS - 1) * 86_400_000), end: day(end) };
}

async function accessToken(env: TenantEnv, google: Google, conn: Connection): Promise<string> {
  const reconnect = async () => {
    await env.DB.prepare(`UPDATE youtube_connections SET status = 'reconnect' WHERE user_id = ?`)
      .bind(conn.user_id)
      .run();
    return new SyncError('YouTube access has expired or was removed. Connect YouTube again.', 409);
  };
  const refreshToken = await open(env.TOKEN_ENC_KEY!, conn.refresh_token, tokenContext(conn.user_id));
  // Happens if TOKEN_ENC_KEY was changed.
  if (!refreshToken) throw await reconnect();
  try {
    const tokens = await google.token({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: env.GOOGLE_CLIENT_ID!,
      client_secret: env.GOOGLE_CLIENT_SECRET!,
    });
    return tokens.access_token;
  } catch (err) {
    if (err instanceof GoogleError && err.code === 'invalid_grant') throw await reconnect();
    throw err;
  }
}

// First-login backfill, one page of the whole upload history at a time. Only
// inserts videos that are missing; thumbnail baselines are recorded later by
// the regular sync. Private videos are left out: that sync reads with an API
// key, can't see them, and would mark them live.
async function backfillPage(db: D1Database, google: Google, token: string, conn: Connection): Promise<StepResult> {
  const page = await google.uploadsPage(token, conn.uploads_playlist_id, BACKFILL_PAGE, conn.backfill_page_token);
  const ids = (page.items ?? []).flatMap((i) => i.snippet?.resourceId?.videoId ?? []);
  let imported = 0;
  if (ids.length > 0) {
    const { results: known } = await db
      // Not filtered by user: video_id is the primary key across everyone.
      .prepare('SELECT video_id FROM youtube_videos WHERE video_id IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(ids))
      .all<{ video_id: string }>();
    const have = new Set(known.map((k) => k.video_id));
    const missing = ids.filter((id) => !have.has(id));
    const details = missing.length > 0 ? await google.videos(token, missing) : [];
    const rows = [];
    for (const item of details) {
      const privacy = item.status?.privacyStatus;
      if (!item.id || !item.snippet?.title || privacy === 'private') continue;
      google.calls += 2; // the /shorts/ check and its redirect
      const { sourceUrl, videoType } = await resolveVideoUrl(item.id);
      rows.push([
        item.id,
        item.snippet.title,
        sourceUrl,
        item.snippet.publishedAt ?? null,
        privacy === 'public' ? 'live' : 'draft',
        videoType,
        item.snippet.thumbnails?.maxres?.url ?? item.snippet.thumbnails?.high?.url ?? null,
      ]);
    }
    const column = (i: number) => `json_extract(value, '$[${i}]')`;
    const { meta } = await db
      .prepare(
        `INSERT OR IGNORE INTO youtube_videos
           (user_id, video_id, title, source_url, publish_date, status, video_type, thumbnail_url)
         SELECT ?, ${[0, 1, 2, 3, 4, 5, 6].map(column).join(', ')} FROM json_each(?)`
      )
      .bind(conn.user_id, JSON.stringify(rows))
      .run();
    imported = meta.changes > 0 ? rows.length : 0;
  }
  await db
    .prepare('UPDATE youtube_connections SET backfill_page_token = ?, backfill_done = ? WHERE user_id = ?')
    .bind(page.nextPageToken ?? null, page.nextPageToken ? 0 : 1, conn.user_id)
    .run();
  return { done: false, stage: 'videos', imported };
}

// Returns [date, videoId, impressions, clicks] rows.
export function parseReachCsv(csv: string): Array<[string, string, number, number]> {
  const [header, ...lines] = csv.split(/\r?\n/).filter(Boolean);
  const columns = (header ?? '').split(',');
  const at = ['date', 'video_id', 'video_thumbnail_impressions', 'video_thumbnail_impressions_ctr'].map((name) => {
    const index = columns.indexOf(name);
    if (index < 0) throw new GoogleError(`Reach report is missing the ${name} column`, 502);
    return index;
  });
  const rows = lines
    .map((line) => line.split(','))
    .map((cells) => at.map((i) => cells[i] ?? ''))
    .filter(([date, videoId]) => /^\d{8}$/.test(date) && videoId)
    // A blank CTR is missing data, not zero clicks: drop the row so its
    // impressions don't pull the rate down.
    .filter(([, , impressions, ctr]) => ctr !== '' || !(Number(impressions) > 0));
  // Google's docs call the CTR a "percentage" without giving its scale. A
  // value above 1 anywhere in the file means it is 0-100, not 0-1.
  const scale = rows.some((r) => Number(r[3]) > 1) ? 100 : 1;
  return rows.map(([date, videoId, impressions, ctr]) => {
    const count = Number(impressions) || 0;
    return [
      `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`,
      videoId,
      count,
      (count * (Number(ctr) || 0)) / scale,
    ];
  });
}

// Imports up to REPORTS_PER_STEP new daily reports, oldest first so a later
// correction for the same day wins. Returns true if more are waiting.
async function importReports(db: D1Database, google: Google, token: string, conn: Connection): Promise<boolean> {
  let jobId = conn.reach_job_id;
  if (!jobId) {
    jobId = await google.reachJobId(token);
    await db.prepare('UPDATE youtube_connections SET reach_job_id = ? WHERE user_id = ?').bind(jobId, conn.user_id).run();
  }
  const reports = await google.reports(token, jobId);
  const { results: seen } = await db
    .prepare('SELECT report_id FROM reach_reports WHERE user_id = ?')
    .bind(conn.user_id)
    .all<{ report_id: string }>();
  const done = new Set(seen.map((r) => r.report_id));
  const fresh: Report[] = reports
    .filter((r) => !done.has(r.id))
    .sort((a, b) => a.createTime.localeCompare(b.createTime));

  for (const report of fresh.slice(0, REPORTS_PER_STEP)) {
    const rows = JSON.stringify(parseReachCsv(await google.downloadReport(token, report.downloadUrl)));
    await db.batch([
      db
        .prepare(
          `DELETE FROM reach_daily WHERE user_id = ?
             AND date IN (SELECT json_extract(value, '$[0]') FROM json_each(?))`
        )
        .bind(conn.user_id, rows),
      db
        .prepare(
          `INSERT OR REPLACE INTO reach_daily (user_id, date, video_id, impressions, clicks)
           SELECT ?, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'),
                  json_extract(value, '$[3]')
           FROM json_each(?)`
        )
        .bind(conn.user_id, rows),
      db
        .prepare('INSERT OR IGNORE INTO reach_reports (user_id, report_id, report_date, create_time) VALUES (?, ?, ?, ?)')
        .bind(conn.user_id, report.id, report.startTime.slice(0, 10), report.createTime),
    ]);
  }
  return fresh.length > REPORTS_PER_STEP;
}

async function writeSnapshots(db: D1Database, google: Google, token: string, userId: string, now: number) {
  const { start, end } = snapshotWindow(now);
  const range = { startDate: start, endDate: end, metrics: METRICS };
  // The "top videos" report returns at most 200 rows.
  const perVideo = await google.analytics(token, { ...range, dimensions: 'video', sort: '-views', maxResults: '200' });
  const [totals] = await google.analytics(token, range);

  const number = (value: unknown) => (typeof value === 'number' ? value : null);
  const stats = (row: Record<string, string | number> | undefined) => {
    const minutes = number(row?.estimatedMinutesWatched);
    const gained = number(row?.subscribersGained);
    const lost = number(row?.subscribersLost);
    return [
      number(row?.views),
      minutes === null ? null : minutes / 60,
      number(row?.averageViewDuration),
      gained === null || lost === null ? null : gained - lost,
    ];
  };
  const videoRows = JSON.stringify(perVideo.map((row) => [row.video, ...stats(row)]));
  const takenAt = new Date(now).toISOString();
  const inWindow = 'user_id = ?1 AND date BETWEEN ?3 AND ?4';
  const reachDays = `(SELECT COUNT(DISTINCT date) FROM reach_daily WHERE ${inWindow})`;
  const [views, hours, duration, subscribers] = stats(totals);

  await db.batch([
    db
      .prepare(
        `INSERT INTO analytics_snapshots
           (user_id, video_id, snapshotted_at, period_start, period_end, impressions, ctr, views,
            watch_time_hours, avg_view_duration_seconds, subscriber_change, reach_days)
         SELECT ?1, v.video_id, ?2, ?3, ?4, r.impressions,
                CASE WHEN r.impressions > 0 THEN r.clicks / r.impressions END,
                a.views, a.hours, a.duration, a.subscribers, ${reachDays}
         FROM youtube_videos v
         LEFT JOIN (SELECT json_extract(value, '$[0]') AS video_id, json_extract(value, '$[1]') AS views,
                           json_extract(value, '$[2]') AS hours, json_extract(value, '$[3]') AS duration,
                           json_extract(value, '$[4]') AS subscribers
                    FROM json_each(?5)) a ON a.video_id = v.video_id
         LEFT JOIN (SELECT video_id, SUM(impressions) AS impressions, SUM(clicks) AS clicks
                    FROM reach_daily WHERE ${inWindow} GROUP BY video_id) r ON r.video_id = v.video_id
         WHERE v.user_id = ?1 AND (a.video_id IS NOT NULL OR r.video_id IS NOT NULL)
         ON CONFLICT (user_id, video_id, period_end) DO UPDATE SET
           snapshotted_at = excluded.snapshotted_at, impressions = excluded.impressions, ctr = excluded.ctr,
           views = excluded.views, watch_time_hours = excluded.watch_time_hours,
           avg_view_duration_seconds = excluded.avg_view_duration_seconds,
           subscriber_change = excluded.subscriber_change, reach_days = excluded.reach_days`
      )
      .bind(userId, takenAt, start, end, videoRows),
    // The channel CTR is weighted by impressions, over every video YouTube
    // reported, not just the ones stored here.
    db
      .prepare(
        `INSERT OR REPLACE INTO channel_snapshots
           (user_id, snapshotted_at, period_start, period_end, avg_ctr, impressions, views,
            watch_time_hours, avg_view_duration_seconds, subscriber_change, reach_days)
         SELECT ?1, ?2, ?3, ?4, CASE WHEN SUM(impressions) > 0 THEN SUM(clicks) / SUM(impressions) END,
                SUM(impressions), ?5, ?6, ?7, ?8, COUNT(DISTINCT date)
         FROM reach_daily WHERE ${inWindow}`
      )
      .bind(userId, takenAt, start, end, views, hours, duration, subscribers),
    db
      .prepare('UPDATE youtube_connections SET last_synced_at = ?, last_error = NULL WHERE user_id = ?')
      .bind(takenAt, userId),
  ]);
}

export async function syncStep(env: TenantEnv, userId: string, google = new Google()): Promise<StepResult> {
  const conn = await getConnection(env.DB, userId);
  if (!conn) throw new SyncError('Connect your YouTube channel first.', 409);
  try {
    const token = await accessToken(env, google, conn);
    if (!conn.backfill_done) return await backfillPage(env.DB, google, token, conn);

    // Without the Reporting API there are no impressions, but the rest of the
    // numbers are still worth storing.
    let warning: string | undefined;
    try {
      if (await importReports(env.DB, google, token, conn)) return { done: false, stage: 'reports' };
    } catch (err) {
      if (!(err instanceof GoogleError)) throw err;
      warning = `Impressions and CTR were not updated: ${err.message}`;
    }
    await writeSnapshots(env.DB, google, token, userId, Date.now());
    if (warning) {
      await env.DB.prepare('UPDATE youtube_connections SET last_error = ? WHERE user_id = ?').bind(warning, userId).run();
    }
    return { done: true, stage: 'snapshot', warning };
  } catch (err) {
    if (err instanceof SyncError) throw err;
    const message = err instanceof GoogleError ? err.message : 'analytics sync failed';
    console.error('Analytics sync failed:', message);
    await env.DB.prepare('UPDATE youtube_connections SET last_error = ? WHERE user_id = ?').bind(message, userId).run();
    throw new SyncError(message, 502);
  }
}

// Daily cron: the longest-waiting channels first, as many steps as fit.
export async function runScheduledAnalytics(env: TenantEnv): Promise<void> {
  // A half-finished configuration must not mark connections as broken.
  if (!authEnabled(env) || authProblems(env).length > 0) return;
  const results = (await connectedUsers(env)).filter((r) => r.status === 'active');
  const google = new Google();
  for (const { user_id: userId, backfill_done: backfillDone } of results) {
    let cost = backfillDone ? SYNC_STEP_COST : BACKFILL_STEP_COST;
    while (google.calls + cost <= SUBREQUEST_LIMIT) {
      let result: StepResult;
      try {
        result = await syncStep(env, userId, google);
      } catch {
        break; // recorded on the connection; don't stop other users
      }
      if (result.done) break;
      if (result.stage !== 'videos') cost = SYNC_STEP_COST;
    }
  }
}

type AccountEnv = { Bindings: TenantEnv; Variables: { tenant: Tenant } };

// Mounted under /api, so the session and cross-site checks have already run.
export const account = new Hono<AccountEnv>();

account.use('*', async (c, next) => {
  if (!authEnabled(c.env)) return c.json({ error: 'sign-in is not enabled' }, 404);
  await next();
});

account.get('/', async (c) => {
  const { userId } = c.var.tenant;
  const session = await readSession(c.env, c.req.raw);
  const connection = await c.env.DB.prepare(
    `SELECT channel_title, status, backfill_done, connected_at, last_synced_at, last_error
     FROM youtube_connections WHERE user_id = ?`
  )
    .bind(userId)
    .first();
  const channel = await c.env.DB.prepare(
    'SELECT * FROM channel_snapshots WHERE user_id = ? ORDER BY period_end DESC LIMIT 1'
  )
    .bind(userId)
    .first();
  return c.json({ email: session?.email, connection, channel });
});

// Latest snapshot per video.
account.get('/analytics', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT s.*, v.title FROM analytics_snapshots s
     JOIN youtube_videos v ON v.video_id = s.video_id AND v.user_id = s.user_id
     WHERE s.user_id = ?1 AND s.period_end =
       (SELECT MAX(period_end) FROM analytics_snapshots WHERE user_id = ?1 AND video_id = s.video_id)
     ORDER BY s.views DESC NULLS LAST`
  )
    .bind(c.var.tenant.userId)
    .all();
  return c.json(results);
});

account.post('/sync', async (c) => {
  try {
    return c.json(await syncStep(c.env, c.var.tenant.userId));
  } catch (err) {
    if (err instanceof SyncError) return c.json({ error: err.message }, err.status);
    return c.json({ error: 'analytics sync failed' }, 502);
  }
});

// Removes Google's access and everything read through it. Videos, notes,
// tests and plans stay.
account.delete('/connection', async (c) => {
  const { userId } = c.var.tenant;
  const conn = await getConnection(c.env.DB, userId);
  if (!conn) return c.json({ error: 'not found' }, 404);
  const token = await open(c.env.TOKEN_ENC_KEY!, conn.refresh_token, tokenContext(userId));
  let revoked = false;
  if (token) {
    try {
      await new Google().revoke(token);
      revoked = true;
    } catch (err) {
      console.error('Token revoke failed:', err instanceof GoogleError ? err.message : 'unexpected error');
    }
  }
  await c.env.DB.batch(
    ['youtube_connections', 'analytics_snapshots', 'channel_snapshots', 'reach_daily', 'reach_reports'].map((table) =>
      c.env.DB.prepare(`DELETE FROM ${table} WHERE user_id = ?`).bind(userId)
    )
  );
  return c.json({ disconnected: true, revoked });
});
