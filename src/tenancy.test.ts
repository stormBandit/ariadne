import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from './index';
import { applySchema } from './test-schema';

// Children before parents, so clearing them in order satisfies foreign keys.
const TABLES = [
  'users',
  'sessions',
  'youtube_connections',
  'analytics_snapshots',
  'channel_snapshots',
  'reach_daily',
  'reach_reports',
  'plan_title_variants',
  'plan_keywords',
  'plan_thumbnail_concepts',
  'plan_templates',
  'videos',
  'content_changelog',
  'video_thumbnails',
  'video_sync_checks',
  'ctr_dismissed',
  'test_variants',
  'tests',
  'keywords',
  'messages',
  'links',
  'youtube_videos',
];

const EMPTY_DOC = { schema: 1, hook_beats: [], sections: [], prepublish: [] };

beforeAll(async () => {
  await applySchema(env.DB);
});

beforeEach(async () => {
  // The seeded global template (user_id NULL) stays.
  for (const table of TABLES) await env.DB.exec(`DELETE FROM ${table} WHERE user_id IS NOT NULL`);
});

// Makes a request as the default tenant, or as `tenant` when given.
function call(method: string, path: string, body?: unknown, tenant?: string) {
  return app.request(
    path,
    { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined },
    tenant ? { ...env, TENANT_ID: tenant } : env
  );
}

async function createVideo(videoId: string, userId: string) {
  await env.DB.prepare(`INSERT INTO youtube_videos (user_id, video_id, title) VALUES (?, ?, ?)`)
    .bind(userId, videoId, `Video ${videoId}`)
    .run();
}

// One of everything on a video, created through the API as its owner.
async function seed(videoId: string, userId: string) {
  await createVideo(videoId, userId);
  const post = async (kind: string, body: unknown) => {
    const res = await call('POST', `/api/content/${videoId}/${kind}`, body, userId);
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: number }).id;
  };
  const ids = {
    link: await post('links', { type: 'other', url: 'https://example.com' }),
    message: await post('messages', { message_body: 'hello' }),
    keyword: await post('keywords', { keyword: 'halifax' }),
    test: await post('tests', { test_type: 'title', variants: [{ value: 'A' }, { value: 'B' }] }),
  };
  await env.DB.prepare(
    `INSERT INTO content_changelog (user_id, video_id, changed_at, change_type, old_value, new_value)
     VALUES (?, ?, '2026-01-01T00:00:00Z', 'title', 'Old', 'New')`
  )
    .bind(userId, videoId)
    .run();
  await seedSignIn(videoId, userId);
  await env.DB.prepare('INSERT INTO ctr_dismissed (user_id, video_id) VALUES (?, ?)').bind(userId, videoId).run();
  const planId = await seedPlan(userId);
  return { ...ids, planId };
}

// The C2 tables. Their endpoints are covered in analytics.test.ts.
async function seedSignIn(videoId: string, userId: string) {
  const bind = (sql: string, ...values: string[]) => env.DB.prepare(sql).bind(...values);
  await env.DB.batch([
    bind(`INSERT INTO users (user_id, google_sub, email) VALUES (?, ?, 'a@example.com')`, userId, `sub-${userId}`),
    bind(`INSERT INTO sessions (id_hash, user_id, expires_at) VALUES (?, ?, '2099-01-01')`, `h-${userId}`, userId),
    bind(
      `INSERT INTO youtube_connections
         (user_id, channel_id, channel_title, uploads_playlist_id, refresh_token, connected_at)
       VALUES (?, 'UC', 'Sample', 'UU', 'sealed', '2026-01-01')`,
      userId
    ),
    bind(
      `INSERT INTO analytics_snapshots (user_id, video_id, snapshotted_at, period_start, period_end)
       VALUES (?, ?, '2026-01-01', '2026-01-01', '2026-01-28')`,
      userId,
      videoId
    ),
    bind(
      `INSERT INTO channel_snapshots (user_id, snapshotted_at, period_start, period_end)
       VALUES (?, '2026-01-01', '2026-01-01', '2026-01-28')`,
      userId
    ),
    bind(`INSERT INTO reach_daily (user_id, date, video_id, impressions, clicks) VALUES (?, '2026-01-01', ?, 1, 0)`, userId, videoId),
    bind(`INSERT INTO reach_reports (user_id, report_id, report_date, create_time) VALUES (?, 'r', '2026-01-01', 'x')`, userId),
  ]);
}

// A plan with a row in each of its child tables.
async function seedPlan(userId: string) {
  const res = await call('POST', '/api/plans', { working_title: `Plan of ${userId}` }, userId);
  expect(res.status).toBe(201);
  const { id } = (await res.json()) as { id: string };
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO plan_title_variants (user_id, video_id, text) VALUES (?, ?, 'T')`).bind(userId, id),
    env.DB.prepare(`INSERT INTO plan_keywords (user_id, video_id, keyword) VALUES (?, ?, 'secret')`).bind(userId, id),
    env.DB.prepare(`INSERT INTO plan_thumbnail_concepts (user_id, video_id, image_data) VALUES (?, ?, 'img')`).bind(
      userId,
      id
    ),
    env.DB.prepare(
      `INSERT INTO plan_templates (id, user_id, name, structure_json) VALUES (?, ?, 'Own', '{"schema":1}')`
    ).bind(`tpl-${userId}`, userId),
  ]);
  return id;
}

async function dump() {
  const rows: Record<string, unknown[]> = {};
  for (const table of TABLES) {
    rows[table] = (await env.DB.prepare(`SELECT * FROM ${table} WHERE user_id IS NOT NULL`).all()).results;
  }
  return rows;
}

describe('tenant isolation', () => {
  it('every table has a user_id column', async () => {
    const { results: tables } = await env.DB.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'`
    ).all<{ name: string }>();
    expect(tables.map((t) => t.name).sort()).toEqual([...TABLES].sort());
    for (const { name } of tables) {
      const { results: columns } = await env.DB.prepare(`PRAGMA table_info(${name})`).all<{ name: string }>();
      expect(columns.map((c) => c.name), name).toContain('user_id');
    }
  });

  it('stamps every row with its owner', async () => {
    await seed('theirs', 'other');
    const rows = await dump();
    for (const table of TABLES.filter((t) => t !== 'video_thumbnails' && t !== 'video_sync_checks')) {
      expect(rows[table].length, table).toBeGreaterThan(0);
      for (const row of rows[table] as Array<{ user_id: string }>) expect(row.user_id, table).toBe('other');
    }
  });

  it('lists and shows only your own videos', async () => {
    await seed('mine', 'dalton');
    await seed('theirs', 'other');

    for (const [tenant, own, foreign] of [
      ['dalton', 'mine', 'theirs'],
      ['other', 'theirs', 'mine'],
    ]) {
      const list = (await (await call('GET', '/api/content', undefined, tenant)).json()) as Array<{ video_id: string }>;
      expect(list.map((v) => v.video_id)).toEqual([own]);
      expect((await call('GET', `/api/content/${own}`, undefined, tenant)).status).toBe(200);
      expect((await call('GET', `/api/content/${foreign}`, undefined, tenant)).status).toBe(404);
    }
  });

  it('404s every write against another tenant and leaves their data untouched', async () => {
    const ids = await seed('mine', 'dalton');
    const before = await dump();
    const variants = [{ value: 'X' }, { value: 'Y' }];

    const attempts: Array<[string, string, unknown?]> = [
      ['PUT', '/api/content/mine', { title: 'Hijacked' }],
      ['DELETE', '/api/content/mine'],
      ['POST', '/api/content/mine/links', { type: 'other', url: 'https://evil.example' }],
      ['POST', '/api/content/mine/messages', { message_body: 'hijack' }],
      ['POST', '/api/content/mine/keywords', { keyword: 'hijack' }],
      ['POST', '/api/content/mine/tests', { test_type: 'title', variants }],
      ['PUT', `/api/links/${ids.link}`, { url: 'https://evil.example' }],
      ['DELETE', `/api/links/${ids.link}`],
      ['DELETE', `/api/messages/${ids.message}`],
      ['DELETE', `/api/keywords/${ids.keyword}`],
      ['PUT', `/api/tests/${ids.test}`, { variants }],
      ['DELETE', `/api/tests/${ids.test}`],
      ['PUT', '/api/ctr-health/dismissed/mine'],
      ['DELETE', '/api/ctr-health/dismissed/mine'],
    ];
    for (const [method, path, body] of attempts) {
      const res = await call(method, path, body, 'other');
      expect(res.status, `${method} ${path}`).toBe(404);
    }

    expect(await dump()).toEqual(before);
  });

  it('lists only your own plans, and searches only your own keywords', async () => {
    const mine = await seedPlan('dalton');
    const theirs = await seedPlan('other');

    for (const [tenant, own] of [
      ['dalton', mine],
      ['other', theirs],
    ]) {
      for (const query of ['', '?status=all', '?q=secret']) {
        const list = (await (await call('GET', `/api/plans${query}`, undefined, tenant)).json()) as Array<{
          id: string;
        }>;
        expect(list.map((p) => p.id), query).toEqual([own]);
      }
    }
  });

  it('404s every plan endpoint against another tenant and leaves their data untouched', async () => {
    const mine = await seedPlan('dalton');
    const theirs = await seedPlan('other');
    const partId = async (table: string) =>
      (await env.DB.prepare(`SELECT id FROM ${table} WHERE user_id = 'dalton'`).first<number>('id'))!;
    const parts = {
      titles: await partId('plan_title_variants'),
      keywords: await partId('plan_keywords'),
      thumbnails: await partId('plan_thumbnail_concepts'),
    };
    const before = await dump();

    const attempts: Array<[string, string, unknown?]> = [
      ['GET', `/api/plans/${mine}`],
      ['PUT', `/api/plans/${mine}`, { working_title: 'Hijacked' }],
      ['DELETE', `/api/plans/${mine}`],
      ['POST', `/api/plans/${mine}/move`, { before_id: theirs }],
      // Their own plan, positioned against one that isn't theirs.
      ['POST', `/api/plans/${theirs}/move`, { after_id: mine }],
      ['POST', `/api/plans/${mine}/duplicate`],
      ['POST', '/api/plans', { working_title: 'Borrowed', template_id: 'tpl-dalton' }],
      ['PUT', `/api/plans/${mine}/doc`, { base_version: 1, doc: EMPTY_DOC }],
      ['PATCH', `/api/plans/${mine}/checks`, [{ id: 'x', checked: true }]],
      ['POST', `/api/plans/${mine}/titles`, { text: 'hijack' }],
      ['POST', `/api/plans/${mine}/keywords`, { keyword: 'hijack' }],
      ['POST', `/api/plans/${mine}/thumbnails`, { overlay_text: 'hijack' }],
      ['GET', `/api/plans/${mine}/thumbnails/${parts.thumbnails}/image`],
    ];
    // Another tenant's row, addressed through their plan or through your own.
    for (const [kind, partId] of Object.entries(parts)) {
      for (const planId of [mine, theirs]) {
        attempts.push(['PUT', `/api/plans/${planId}/${kind}/${partId}`, { is_test_candidate: 1, keyword: 'hijack' }]);
        attempts.push(['DELETE', `/api/plans/${planId}/${kind}/${partId}`]);
      }
    }
    for (const [method, path, body] of attempts) {
      const res = await call(method, path, body, 'other');
      expect(res.status, `${method} ${path}`).toBe(404);
    }

    expect(await dump()).toEqual(before);
  });

  it('404s adding to a video that does not exist', async () => {
    const res = await call('POST', '/api/content/nope/links', { type: 'other', url: 'https://example.com' });
    expect(res.status).toBe(404);
  });
});
