import { createExecutionContext, env, fetchMock, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANALYTICS_CRON, parseReachCsv, snapshotWindow } from './analytics';
import worker from './index';
import { authEnv, Browser, connect, mockGoogle, mockToken, signIn } from './test-google';
import { applySchema } from './test-schema';
import { listTenants } from './tenant';
import config from '../wrangler.toml?raw';

const DATA = 'https://www.googleapis.com';
const REPORTING = 'https://youtubereporting.googleapis.com';
const ANALYTICS = 'https://youtubeanalytics.googleapis.com';
const TABLES = [
  'sessions',
  'users',
  'youtube_connections',
  'analytics_snapshots',
  'channel_snapshots',
  'reach_daily',
  'reach_reports',
  'youtube_videos',
];

beforeAll(async () => {
  await applySchema(env.DB);
  fetchMock.activate();
  fetchMock.disableNetConnect();
  fetchMock.get('https://www.youtube.com').intercept({ path: /\/shorts\// }).reply(200, '').persist();
});

beforeEach(async () => {
  for (const table of TABLES) await env.DB.exec(`DELETE FROM ${table}`);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const all = async <T = Record<string, unknown>>(sql: string) => (await env.DB.prepare(sql).all<T>()).results;
const compact = (date: string) => date.replace(/-/g, '');

async function connected(browser = new Browser()) {
  await signIn(browser);
  await connect(browser);
  return browser;
}

const addVideo = (id: string, userId = 'dalton') =>
  env.DB.prepare('INSERT INTO youtube_videos (user_id, video_id, title) VALUES (?, ?, ?)')
    .bind(userId, id, `Video ${id}`)
    .run();

async function backfilled(browser?: Browser) {
  const b = await connected(browser);
  await env.DB.exec('UPDATE youtube_connections SET backfill_done = 1');
  return b;
}

const sync = (browser: Browser) => browser.post('/api/account/sync');

const report = (id: string, date: string, createTime: string) => ({
  id,
  startTime: `${date}T08:00:00Z`,
  createTime,
  downloadUrl: `${REPORTING}/v1/media/${id}?alt=media`,
});

function csv(rows: Array<[string, string, number, number]>) {
  const lines = rows.map(([date, video, impressions, ctr]) => [compact(date), 'UC', video, impressions, ctr].join(','));
  return ['date,channel_id,video_id,video_thumbnail_impressions,video_thumbnail_impressions_ctr', ...lines].join('\n');
}

const download = (id: string, body: string) => mockGoogle(REPORTING, new RegExp(`^/v1/media/${id}\\?`), body);

function mockReports(reports: unknown[], files: Record<string, string> = {}) {
  mockGoogle(REPORTING, /^\/v1\/jobs\/job1\/reports/, { reports });
  for (const [id, body] of Object.entries(files)) download(id, body);
}

const mockJob = () =>
  mockGoogle(REPORTING, /^\/v1\/jobs$/, { jobs: [{ id: 'job1', reportTypeId: 'channel_reach_basic_a1' }] });

const COLUMNS = ['views', 'estimatedMinutesWatched', 'averageViewDuration', 'subscribersGained', 'subscribersLost'];

function mockAnalytics(perVideo: unknown[][], totals: unknown[] | null) {
  const headers = (names: string[]) => names.map((name) => ({ name }));
  mockGoogle(ANALYTICS, /^\/v2\/reports\?.*dimensions=video/, {
    columnHeaders: headers(['video', ...COLUMNS]),
    rows: perVideo,
  });
  mockGoogle(ANALYTICS, /^\/v2\/reports\?(?!.*dimensions)/, {
    columnHeaders: headers(COLUMNS),
    ...(totals ? { rows: [totals] } : {}),
  });
}

describe('first-login backfill', () => {
  function mockPage(ids: string[], nextPageToken?: string) {
    mockGoogle(DATA, /^\/youtube\/v3\/playlistItems/, {
      nextPageToken,
      items: ids.map((videoId) => ({ snippet: { resourceId: { videoId } } })),
    });
  }
  const video = (id: string, privacyStatus: string) => ({
    id,
    status: { privacyStatus },
    snippet: {
      title: `Title ${id}`,
      publishedAt: '2025-05-01T00:00:00Z',
      thumbnails: { high: { url: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` } },
    },
  });

  it('imports the whole history a page at a time, skipping private videos', async () => {
    const browser = await connected();
    await addVideo('known');

    mockToken({ access_token: 'at' });
    mockPage(['known', 'pub', 'hidden', 'private'], 'page2');
    mockGoogle(DATA, /^\/youtube\/v3\/videos/, {
      items: [video('pub', 'public'), video('hidden', 'unlisted'), video('private', 'private')],
    });
    expect(await (await sync(browser)).json()).toEqual({ done: false, stage: 'videos', imported: 2 });

    mockToken({ access_token: 'at' });
    mockPage(['known']);
    expect(await (await sync(browser)).json()).toEqual({ done: false, stage: 'videos', imported: 0 });

    const rows = await all('SELECT video_id, user_id, title, status, video_type FROM youtube_videos ORDER BY video_id');
    expect(rows).toEqual([
      { video_id: 'hidden', user_id: 'dalton', title: 'Title hidden', status: 'draft', video_type: 'short' },
      { video_id: 'known', user_id: 'dalton', title: 'Video known', status: 'draft', video_type: 'video' },
      { video_id: 'pub', user_id: 'dalton', title: 'Title pub', status: 'live', video_type: 'short' },
    ]);
    const conn = await env.DB.prepare('SELECT backfill_done FROM youtube_connections').first();
    expect(conn).toEqual({ backfill_done: 1 });
    fetchMock.assertNoPendingInterceptors();
  });
});

describe('analytics sync', () => {
  it('stores impressions, CTR and video stats, with an impression-weighted channel CTR', async () => {
    const browser = await backfilled();
    await addVideo('a');
    await addVideo('b');
    await addVideo('idle');
    const { start, end } = snapshotWindow();

    mockToken({ access_token: 'at' });
    mockGoogle(REPORTING, /^\/v1\/jobs$/, { jobs: [] });
    mockGoogle(REPORTING, /^\/v1\/jobs$/, { id: 'job1' }, {
      method: 'POST',
      check: (body) => expect(JSON.parse(body).reportTypeId).toBe('channel_reach_basic_a1'),
    });
    mockReports(
      [report('r2', start, '2026-02-02'), report('r1', end, '2026-02-01')],
      {
        r1: csv([[end, 'a', 1000, 0.05]]),
        r2: csv([
          [start, 'a', 1000, 0.03],
          [start, 'not-ours', 2000, 0.01],
        ]),
      }
    );
    mockAnalytics(
      [
        ['a', 500, 600, 72, 10, 3],
        ['b', 40, 30, 45, 0, 0],
      ],
      [900, 1200, 80, 20, 5]
    );
    expect(await (await sync(browser)).json()).toEqual({ done: true, stage: 'snapshot' });

    const rows = await all('SELECT * FROM analytics_snapshots ORDER BY video_id');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      video_id: 'a',
      user_id: 'dalton',
      period_start: start,
      period_end: end,
      impressions: 2000,
      ctr: 0.04,
      views: 500,
      watch_time_hours: 10,
      avg_view_duration_seconds: 72,
      subscriber_change: 7,
      reach_days: 2,
    });
    expect(rows[1]).toMatchObject({ video_id: 'b', impressions: null, ctr: null, views: 40 });
    const [channel] = await all('SELECT * FROM channel_snapshots');
    expect(channel).toMatchObject({ impressions: 4000, avg_ctr: 0.025, views: 900, watch_time_hours: 20 });

    const latest = (await (await browser.get('/api/account/analytics')).json()) as Array<{ title: string }>;
    expect(latest.map((r) => r.title)).toEqual(['Video a', 'Video b']);
    const summary = (await (await browser.get('/api/account')).json()) as any;
    expect(summary.channel.avg_ctr).toBe(0.025);
    expect(summary.connection.last_synced_at).toBeTruthy();
    fetchMock.assertNoPendingInterceptors();
  });

  it('imports reports in bounded batches, replaces corrected days and repeats without duplicates', async () => {
    const browser = await backfilled();
    await addVideo('a');
    const { end } = snapshotWindow();
    const date = (i: number) => new Date(Date.parse(end) - i * 86_400_000).toISOString().slice(0, 10);
    const reports = Array.from({ length: 12 }, (_, i) => report(`r${i}`, date(i), `2026-02-${String(i + 1).padStart(2, '0')}`));
    const files = Object.fromEntries(reports.map((r, i) => [r.id, csv([[date(i), 'a', 100, 0.1]])]));
    const first = Object.fromEntries(Object.entries(files).slice(0, 10));

    mockToken({ access_token: 'at' });
    mockJob();
    mockReports(reports, first);
    expect(await (await sync(browser)).json()).toEqual({ done: false, stage: 'reports' });

    // A later report for a day already imported replaces that day.
    const fix = report('fix', date(0), '2026-03-01');
    mockToken({ access_token: 'at' });
    mockReports([...reports, fix], { r10: files.r10, r11: files.r11, fix: csv([[date(0), 'a', 300, 0.1]]) });
    mockAnalytics([], null);
    expect(await (await sync(browser)).json()).toMatchObject({ done: true });

    mockToken({ access_token: 'at' });
    mockReports([...reports, fix]);
    mockAnalytics([], null);
    expect(await (await sync(browser)).json()).toMatchObject({ done: true });

    const rows = await all('SELECT impressions, reach_days, views FROM analytics_snapshots');
    expect(rows).toEqual([{ impressions: 1400, reach_days: 12, views: null }]);
    expect(await all('SELECT * FROM channel_snapshots')).toHaveLength(1);
    fetchMock.assertNoPendingInterceptors();
  });

  it('follows report list pages', async () => {
    const browser = await backfilled();
    const { end } = snapshotWindow();
    mockToken({ access_token: 'at' });
    mockJob();
    mockGoogle(REPORTING, /^\/v1\/jobs\/job1\/reports$/, { reports: [], nextPageToken: 'n' });
    mockGoogle(REPORTING, /^\/v1\/jobs\/job1\/reports\?pageToken=n/, { reports: [report('p', end, '2026')] });
    download('p', csv([]));
    mockAnalytics([], null);
    expect(await (await sync(browser)).json()).toMatchObject({ done: true });
    fetchMock.assertNoPendingInterceptors();
  });

  it('still stores view stats when the Reporting API fails, and says so', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const browser = await backfilled();
    await addVideo('a');
    mockToken({ access_token: 'at' });
    mockGoogle(REPORTING, /^\/v1\/jobs$/, { error: { status: 'PERMISSION_DENIED' } }, { status: 403 });
    mockAnalytics([['a', 5, 6, 7, 1, 0]], [5, 6, 7, 1, 0]);
    const body = (await (await sync(browser)).json()) as { warning: string };
    expect(body.warning).toContain('403 PERMISSION_DENIED');
    expect(await all('SELECT views, ctr FROM analytics_snapshots')).toEqual([{ views: 5, ctr: null }]);
    const conn = await env.DB.prepare('SELECT last_error FROM youtube_connections').first<{ last_error: string }>();
    expect(conn!.last_error).toContain('403');
    fetchMock.assertNoPendingInterceptors();
  });

  it('never sends the token to a non-Google download address', async () => {
    const browser = await backfilled();
    mockToken({ access_token: 'at' });
    mockJob();
    mockReports([{ ...report('x', '2026-01-01', '2026'), downloadUrl: 'https://evil.example/x' }]);
    mockAnalytics([], null);
    const body = (await (await sync(browser)).json()) as { warning: string };
    expect(body.warning).toContain('not a Google address');
  });

  it('asks to reconnect when Google rejects the refresh token', async () => {
    const browser = await backfilled();
    mockToken({ error: 'invalid_grant' }, { status: 400 });
    const res = await sync(browser);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain('Connect YouTube again');
    expect(await all('SELECT status FROM youtube_connections')).toEqual([{ status: 'reconnect' }]);
  });

  it('asks to reconnect when the encryption key has changed', async () => {
    const browser = await backfilled();
    browser.env = authEnv({ TOKEN_ENC_KEY: btoa('z'.repeat(32)) });
    expect((await sync(browser)).status).toBe(409);
  });

  it.each<[string, () => void, string]>([
    ['an error status', () => mockToken('<html>', { status: 500 }), '500'],
    ['an unreadable body', () => mockToken('not json'), 'unreadable'],
    ['no access token', () => mockToken({}), 'no access token'],
    ['no network', () => {}, 'Could not reach Google'],
  ])('returns a clear 502 on %s', async (_name, arrange, message) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const browser = await backfilled();
    arrange();
    const res = await sync(browser);
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toContain(message);
  });

  it('needs a connected channel', async () => {
    const browser = new Browser();
    await signIn(browser);
    expect((await sync(browser)).status).toBe(409);
  });
});

describe('reach CSV', () => {
  it('reads CTR as a fraction or a percentage', () => {
    expect(parseReachCsv(csv([['2026-01-02', 'a', 200, 0.05]]))).toEqual([['2026-01-02', 'a', 200, 10]]);
    expect(parseReachCsv(csv([['2026-01-02', 'a', 200, 5]]))).toEqual([['2026-01-02', 'a', 200, 10]]);
  });

  it('treats a blank CTR as missing data, not zero clicks', () => {
    expect(parseReachCsv(csv([['2026-01-02', 'a', 200, '' as unknown as number], ['2026-01-02', 'b', 100, 0]]))).toEqual([
      ['2026-01-02', 'b', 100, 0],
    ]);
  });

  it('skips unusable lines and rejects a file without the columns', () => {
    const header = 'video_id,date,video_thumbnail_impressions,video_thumbnail_impressions_ctr';
    expect(parseReachCsv(`${header}\r\n,20260102,1,0\nb,bad,1,0\nc,20260102,,\nd`)).toEqual([
      ['2026-01-02', 'c', 0, 0],
    ]);
    expect(() => parseReachCsv('date,video_id')).toThrow('video_thumbnail_impressions');
    expect(() => parseReachCsv('')).toThrow();
  });
});

describe('disconnect', () => {
  it('revokes access and deletes only this user’s analytics', async () => {
    const browser = await backfilled();
    await addVideo('a');
    await addVideo('theirs', 'other');
    for (const [user, video] of [
      ['dalton', 'a'],
      ['other', 'theirs'],
    ]) {
      await env.DB.prepare(
        `INSERT INTO analytics_snapshots (user_id, video_id, snapshotted_at, period_start, period_end)
         VALUES (?, ?, 'x', 'x', 'x')`
      )
        .bind(user, video)
        .run();
    }
    let revoked = '';
    mockGoogle('https://oauth2.googleapis.com', /^\/revoke$/, {}, { method: 'POST', check: (body) => (revoked = body) });
    const res = await browser.request('DELETE', '/api/account/connection');
    expect(await res.json()).toEqual({ disconnected: true, revoked: true });
    expect(revoked).toBe('token=rt-secret');
    expect(await all('SELECT * FROM youtube_connections')).toHaveLength(0);
    expect(await all('SELECT user_id FROM analytics_snapshots')).toEqual([{ user_id: 'other' }]);
    expect(await all('SELECT * FROM youtube_videos')).toHaveLength(2);
    expect((await browser.request('DELETE', '/api/account/connection')).status).toBe(404);
  });

  it('forgets the token even if Google cannot be told', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const browser = await backfilled();
    mockGoogle('https://oauth2.googleapis.com', /^\/revoke$/, {}, { method: 'POST', status: 400 });
    const res = await browser.request('DELETE', '/api/account/connection');
    expect(await res.json()).toEqual({ disconnected: true, revoked: false });
    expect(await all('SELECT * FROM youtube_connections')).toHaveLength(0);
  });
});

describe('tenant isolation', () => {
  it('shows a second user none of the owner’s analytics', async () => {
    await backfilled();
    await addVideo('a');
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO analytics_snapshots (user_id, video_id, snapshotted_at, period_start, period_end)
         VALUES ('dalton', 'a', 'x', 'x', 'x')`
      ),
      env.DB.prepare(
        `INSERT INTO channel_snapshots (user_id, snapshotted_at, period_start, period_end)
         VALUES ('dalton', 'x', 'x', 'x')`
      ),
    ]);
    const other = new Browser(authEnv({ ALLOWED_EMAILS: 'other@example.com' }));
    await signIn(other, 'other@example.com');
    expect(await (await other.get('/api/account')).json()).toEqual({
      email: 'other@example.com',
      connection: null,
      channel: null,
    });
    expect(await (await other.get('/api/account/analytics')).json()).toEqual([]);
    expect((await sync(other)).status).toBe(409);
    expect((await other.request('DELETE', '/api/account/connection')).status).toBe(404);
    expect(await all('SELECT * FROM youtube_connections')).toHaveLength(1);
  });
});

describe('scheduled', () => {
  const run = async (testEnv: ReturnType<typeof authEnv>) => {
    const ctx = createExecutionContext();
    await worker.scheduled({ cron: ANALYTICS_CRON } as ScheduledEvent, testEnv as never, ctx);
    await waitOnExecutionContext(ctx);
  };

  it('has the cron in wrangler.toml', () => {
    expect(config).toContain(`"${ANALYTICS_CRON}"`);
  });

  it('does nothing with sign-in off', async () => {
    await backfilled();
    await run(env as ReturnType<typeof authEnv>);
  });

  it('leaves connections alone while sign-in is half configured', async () => {
    await backfilled();
    await run(authEnv({ TOKEN_ENC_KEY: '' }));
    expect(await all('SELECT status FROM youtube_connections')).toEqual([{ status: 'active' }]);
  });

  it('runs steps until a channel is done', async () => {
    await backfilled();
    mockToken({ access_token: 'at' });
    mockJob();
    mockReports([]);
    mockAnalytics([], null);
    await run(authEnv());
    expect(await all('SELECT * FROM channel_snapshots')).toHaveLength(1);
    fetchMock.assertNoPendingInterceptors();
  });

  it('keeps going past one channel that fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await backfilled();
    mockToken({}, { status: 500 });
    await run(authEnv());
    const conn = await env.DB.prepare('SELECT last_error FROM youtube_connections').first<{ last_error: string }>();
    expect(conn!.last_error).toContain('500');
    fetchMock.assertNoPendingInterceptors();
  });

  it('syncs uploads for the owner and every connected user', async () => {
    expect(await listTenants(env as ReturnType<typeof authEnv>)).toEqual([
      { userId: 'dalton', uploadsPlaylistId: env.YOUTUBE_UPLOADS_PLAYLIST_ID },
    ]);
    await env.DB.prepare(
      `INSERT INTO youtube_connections (user_id, channel_id, channel_title, uploads_playlist_id, refresh_token, connected_at)
       VALUES ('u_2', 'UC2', 'Two', 'UUtwo', 'x', 'x')`
    ).run();
    await env.DB.prepare(`INSERT INTO users (user_id, google_sub, email) VALUES ('u_2', 's2', 'two@example.com')`).run();
    // Not on the allowlist: not synced.
    expect(await listTenants(authEnv())).toEqual([{ userId: 'dalton', uploadsPlaylistId: 'UUowner' }]);
    expect(await listTenants(authEnv({ ALLOWED_EMAILS: 'two@example.com' }))).toEqual([
      { userId: 'dalton', uploadsPlaylistId: 'UUowner' },
      { userId: 'u_2', uploadsPlaylistId: 'UUtwo' },
    ]);
  });
});

describe('edge cases', () => {
  const page = (items: unknown[]) => mockGoogle(DATA, /^\/youtube\/v3\/playlistItems/, { items });

  it('backfills videos with missing details, and does nothing for an empty channel', async () => {
    const browser = await connected();
    mockToken({ access_token: 'at' });
    page([{ snippet: { resourceId: { videoId: 'bare' } } }, {}]);
    mockGoogle(DATA, /^\/youtube\/v3\/videos/, {
      items: [{ id: 'bare', status: { privacyStatus: 'public' }, snippet: { title: 'Bare' } }, { id: 'untitled' }],
    });
    expect(await (await sync(browser)).json()).toMatchObject({ imported: 1 });
    expect(await all('SELECT publish_date, thumbnail_url FROM youtube_videos')).toEqual([
      { publish_date: null, thumbnail_url: null },
    ]);

    await env.DB.exec('UPDATE youtube_connections SET backfill_done = 0');
    mockToken({ access_token: 'at' });
    mockGoogle(DATA, /^\/youtube\/v3\/playlistItems/, {});
    expect(await (await sync(browser)).json()).toMatchObject({ stage: 'videos', imported: 0 });
  });

  it('runs a whole backfill and sync from the cron', async () => {
    await connected();
    mockToken({ access_token: 'at' });
    page([]);
    const { end } = snapshotWindow();
    const reports = Array.from({ length: 11 }, (_, i) => report(`r${i}`, end, `2026-02-${i + 10}`));
    mockToken({ access_token: 'at' });
    mockJob();
    mockReports(reports, Object.fromEntries(reports.slice(0, 10).map((r) => [r.id, csv([])])));
    mockToken({ access_token: 'at' });
    mockReports(reports, { r10: csv([]) });
    mockAnalytics([], null);
    const ctx = createExecutionContext();
    await worker.scheduled({ cron: ANALYTICS_CRON } as ScheduledEvent, authEnv() as never, ctx);
    await waitOnExecutionContext(ctx);
    expect(await all('SELECT * FROM channel_snapshots')).toHaveLength(1);
    fetchMock.assertNoPendingInterceptors();
  });

  it('disconnects without calling Google when the token can no longer be read', async () => {
    const browser = await backfilled();
    browser.env = authEnv({ TOKEN_ENC_KEY: btoa('z'.repeat(32)) });
    const res = await browser.request('DELETE', '/api/account/connection');
    expect(await res.json()).toEqual({ disconnected: true, revoked: false });
  });

  it('returns a plain 502 for an unexpected failure', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const browser = await backfilled();
    mockToken({ access_token: 'at' });
    mockJob();
    mockReports([report('bad', '2026-01-01', '2026')], {
      bad: 'date,video_id,video_thumbnail_impressions,video_thumbnail_impressions_ctr',
    });
    mockGoogle(ANALYTICS, /^\/v2\/reports/, { rows: 'not rows' });
    mockGoogle(ANALYTICS, /^\/v2\/reports/, {});
    const res = await sync(browser);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'analytics sync failed' });
  });
});
