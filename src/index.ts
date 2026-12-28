import { Hono } from 'hono';
import { account, ANALYTICS_CRON, runScheduledAnalytics } from './analytics';
import { auth, isCrossSiteWrite } from './auth';
import { connectivity, UpstreamUnreachableError } from './connectivity';
import { planDoc } from './plan-doc';
import { planFieldsheet } from './plan-fieldsheet';
import { planLink } from './plan-link';
import { planParts } from './plan-parts';
import { ctrHealth } from './ctr-health';
import { planner } from './planner';
import { authEnabled, authProblems, listTenants, readSession, resolveTenant, type Tenant, type TenantEnv } from './tenant';
import { testLog } from './testlog';
import { syncYouTubeUploads } from './youtube';

type Bindings = TenantEnv & {
  ASSETS: Fetcher;
  YOUTUBE_API_KEY: string;
};

const app = new Hono<{ Bindings: Bindings; Variables: { tenant: Tenant } }>();

app.use('/api/*', async (c, next) => {
  const signInOn = authEnabled(c.env);
  if (signInOn) {
    c.header('Cache-Control', 'no-store');
    if (authProblems(c.env).length > 0) return c.json({ error: 'sign-in is not fully configured' }, 503);
    if (isCrossSiteWrite(c.req.raw)) return c.json({ error: 'cross-site request refused' }, 403);
  }
  const tenant = await resolveTenant(c.env, c.req.raw);
  if (!tenant) return c.json({ error: 'sign in required' }, 401);
  c.set('tenant', tenant);
  await next();
});

// Child rows may only be attached to a video the tenant owns. Another tenant's
// video is reported as missing, the same as one that doesn't exist.
async function ownsVideo(db: D1Database, userId: string, videoId: string): Promise<boolean> {
  const row = await db
    .prepare('SELECT 1 FROM youtube_videos WHERE video_id = ? AND user_id = ?')
    .bind(videoId, userId)
    .first();
  return row !== null;
}

app.get('/api/content', async (c) => {
  // {title,thumbnail}_test_status/_end_date reflect the most recently created
  // test of each type for the video (if any) — the dashboard derives the
  // "In Progress / Inconclusive / Conclusive" badges from these columns
  // rather than joining full test rows. test_titles holds every title-test
  // variant (newline-separated) so the dashboard search can match them.
  const latest = (type: string, col: string) =>
    `(SELECT t.${col} FROM tests t WHERE t.content_id = v.video_id AND t.user_id = v.user_id AND t.test_type = '${type}'
        ORDER BY t.created_at DESC, t.id DESC LIMIT 1)`;
  const { results } = await c.env.DB.prepare(
    `SELECT v.*,
       ${latest('title', 'status')} AS title_test_status,
       ${latest('title', 'end_date')} AS title_test_end_date,
       ${latest('thumbnail', 'status')} AS thumbnail_test_status,
       ${latest('thumbnail', 'end_date')} AS thumbnail_test_end_date,
       (SELECT group_concat(tv.value, char(10)) FROM test_variants tv
          JOIN tests t ON t.id = tv.test_id
          WHERE t.content_id = v.video_id AND t.user_id = v.user_id AND t.test_type = 'title') AS test_titles
     FROM youtube_videos v
     WHERE v.user_id = ?
     ORDER BY v.publish_date DESC NULLS LAST, v.created_at DESC`
  )
    .bind(c.var.tenant.userId)
    .all();
  return c.json(results);
});

app.get('/api/content/:id', async (c) => {
  const { userId } = c.var.tenant;
  const id = c.req.param('id');
  const content = await c.env.DB.prepare('SELECT * FROM youtube_videos WHERE video_id = ? AND user_id = ?')
    .bind(id, userId)
    .first();
  if (!content) {
    return c.json({ error: 'not found' }, 404);
  }
  const { results: links } = await c.env.DB.prepare(
    'SELECT * FROM links WHERE content_id = ? AND user_id = ? ORDER BY created_at'
  )
    .bind(id, userId)
    .all();
  const { results: messages } = await c.env.DB.prepare(
    'SELECT * FROM messages WHERE content_id = ? AND user_id = ? ORDER BY created_at'
  )
    .bind(id, userId)
    .all();
  const { results: keywords } = await c.env.DB.prepare(
    'SELECT * FROM keywords WHERE content_id = ? AND user_id = ? ORDER BY created_at'
  )
    .bind(id, userId)
    .all();
  const { results: tests } = await c.env.DB.prepare(
    'SELECT * FROM tests WHERE content_id = ? AND user_id = ? ORDER BY created_at'
  )
    .bind(id, userId)
    .all<{ id: number }>();
  const { results: variants } = await c.env.DB.prepare(
    `SELECT test_variants.* FROM test_variants
     JOIN tests ON tests.id = test_variants.test_id
     WHERE tests.content_id = ? AND test_variants.user_id = ? ORDER BY test_variants.created_at`
  )
    .bind(id, userId)
    .all<{ test_id: number }>();
  const testsWithVariants = tests.map((test) => ({
    ...test,
    variants: variants.filter((v) => v.test_id === test.id),
  }));
  // Thumbnail rows with no old_value are from the initial thumbnail_url
  // backfill (stored for the first time, not changed), so they're excluded.
  const { results: changelog } = await c.env.DB.prepare(
    `SELECT * FROM content_changelog
     WHERE video_id = ? AND user_id = ? AND NOT (change_type = 'thumbnail' AND old_value IS NULL)
     ORDER BY changed_at DESC, id DESC`
  )
    .bind(id, userId)
    .all();
  return c.json({ ...content, links, messages, keywords, tests: testsWithVariants, changelog });
});

app.put('/api/content/:id', async (c) => {
  const { userId } = c.var.tenant;
  const id = c.req.param('id');
  const { title, source_url, publish_date, status, video_type } = await c.req.json();
  const { meta } = await c.env.DB.prepare(
    `UPDATE youtube_videos
     SET title = COALESCE(?, title),
         source_url = COALESCE(?, source_url),
         publish_date = COALESCE(?, publish_date),
         status = COALESCE(?, status),
         video_type = COALESCE(?, video_type)
     WHERE video_id = ? AND user_id = ?`
  )
    .bind(title ?? null, source_url ?? null, publish_date ?? null, status ?? null, video_type ?? null, id, userId)
    .run();
  if (meta.changes === 0) {
    return c.json({ error: 'not found' }, 404);
  }
  const row = await c.env.DB.prepare('SELECT * FROM youtube_videos WHERE video_id = ? AND user_id = ?')
    .bind(id, userId)
    .first();
  return c.json(row);
});

app.delete('/api/content/:id', async (c) => {
  const { userId } = c.var.tenant;
  const id = c.req.param('id');
  const { meta } = await c.env.DB.prepare('DELETE FROM youtube_videos WHERE video_id = ? AND user_id = ?')
    .bind(id, userId)
    .run();
  if (meta.changes === 0) {
    return c.json({ error: 'not found' }, 404);
  }
  return c.body(null, 204);
});

app.post('/api/content/:id/links', async (c) => {
  const contentId = c.req.param('id');
  const { type, label, url } = await c.req.json();
  if (!type || !url) {
    return c.json({ error: 'type and url are required' }, 400);
  }
  const { userId } = c.var.tenant;
  if (!(await ownsVideo(c.env.DB, userId, contentId))) {
    return c.json({ error: 'not found' }, 404);
  }
  const { meta } = await c.env.DB.prepare(
    'INSERT INTO links (user_id, content_id, type, label, url) VALUES (?, ?, ?, ?, ?)'
  )
    .bind(userId, contentId, type, label ?? null, url)
    .run();
  const row = await c.env.DB.prepare('SELECT * FROM links WHERE id = ? AND user_id = ?')
    .bind(meta.last_row_id, userId)
    .first();
  return c.json(row, 201);
});

app.put('/api/links/:id', async (c) => {
  const { userId } = c.var.tenant;
  const id = c.req.param('id');
  const { type, label, url } = await c.req.json();
  const { meta } = await c.env.DB.prepare(
    `UPDATE links
     SET type = COALESCE(?, type),
         label = COALESCE(?, label),
         url = COALESCE(?, url)
     WHERE id = ? AND user_id = ?`
  )
    .bind(type ?? null, label ?? null, url ?? null, id, userId)
    .run();
  if (meta.changes === 0) {
    return c.json({ error: 'not found' }, 404);
  }
  const row = await c.env.DB.prepare('SELECT * FROM links WHERE id = ? AND user_id = ?').bind(id, userId).first();
  return c.json(row);
});

app.delete('/api/links/:id', async (c) => {
  const { userId } = c.var.tenant;
  const id = c.req.param('id');
  const { meta } = await c.env.DB.prepare('DELETE FROM links WHERE id = ? AND user_id = ?')
    .bind(id, userId)
    .run();
  if (meta.changes === 0) {
    return c.json({ error: 'not found' }, 404);
  }
  return c.body(null, 204);
});

app.post('/api/content/:id/messages', async (c) => {
  const contentId = c.req.param('id');
  const { platform, trigger_word, message_body } = await c.req.json();
  if (!message_body) {
    return c.json({ error: 'message_body is required' }, 400);
  }
  const { userId } = c.var.tenant;
  if (!(await ownsVideo(c.env.DB, userId, contentId))) {
    return c.json({ error: 'not found' }, 404);
  }
  const { meta } = await c.env.DB.prepare(
    'INSERT INTO messages (user_id, content_id, platform, trigger_word, message_body) VALUES (?, ?, ?, ?, ?)'
  )
    .bind(userId, contentId, platform ?? null, trigger_word ?? null, message_body)
    .run();
  const row = await c.env.DB.prepare('SELECT * FROM messages WHERE id = ? AND user_id = ?')
    .bind(meta.last_row_id, userId)
    .first();
  return c.json(row, 201);
});

app.delete('/api/messages/:id', async (c) => {
  const { userId } = c.var.tenant;
  const id = c.req.param('id');
  const { meta } = await c.env.DB.prepare('DELETE FROM messages WHERE id = ? AND user_id = ?')
    .bind(id, userId)
    .run();
  if (meta.changes === 0) {
    return c.json({ error: 'not found' }, 404);
  }
  return c.body(null, 204);
});

const SEARCH_VOLUMES = ['Poor', 'Fair', 'Good', 'Great', 'Excellent'];

app.post('/api/content/:id/keywords', async (c) => {
  const contentId = c.req.param('id');
  const { keyword, weighted_score, search_volume } = await c.req.json();
  if (!keyword) {
    return c.json({ error: 'keyword is required' }, 400);
  }
  if (search_volume && !SEARCH_VOLUMES.includes(search_volume)) {
    return c.json({ error: `search_volume must be one of: ${SEARCH_VOLUMES.join(', ')}` }, 400);
  }
  const { userId } = c.var.tenant;
  if (!(await ownsVideo(c.env.DB, userId, contentId))) {
    return c.json({ error: 'not found' }, 404);
  }
  const { meta } = await c.env.DB.prepare(
    'INSERT INTO keywords (user_id, content_id, keyword, weighted_score, search_volume) VALUES (?, ?, ?, ?, ?)'
  )
    .bind(userId, contentId, keyword, weighted_score ?? null, search_volume ?? null)
    .run();
  const row = await c.env.DB.prepare('SELECT * FROM keywords WHERE id = ? AND user_id = ?')
    .bind(meta.last_row_id, userId)
    .first();
  return c.json(row, 201);
});

app.delete('/api/keywords/:id', async (c) => {
  const { userId } = c.var.tenant;
  const id = c.req.param('id');
  const { meta } = await c.env.DB.prepare('DELETE FROM keywords WHERE id = ? AND user_id = ?')
    .bind(id, userId)
    .run();
  if (meta.changes === 0) {
    return c.json({ error: 'not found' }, 404);
  }
  return c.body(null, 204);
});

// Title tests compare titles against each other, so at least 2 variants are
// required. Thumbnail tests can just track a single thumbnail's performance.
const MIN_VARIANTS: Record<string, number> = { title: 2, thumbnail: 1 };

app.post('/api/content/:id/tests', async (c) => {
  const contentId = c.req.param('id');
  const { test_type, status, start_date, end_date, notes, variants } = await c.req.json();
  const minVariants = MIN_VARIANTS[test_type] ?? 2;
  if (!test_type || !Array.isArray(variants) || variants.length < minVariants) {
    return c.json({ error: `test_type and at least ${minVariants} variant(s) are required` }, 400);
  }
  if (variants.some((v) => !v.value)) {
    return c.json({ error: 'every variant requires a value' }, 400);
  }
  const { userId } = c.var.tenant;
  if (!(await ownsVideo(c.env.DB, userId, contentId))) {
    return c.json({ error: 'not found' }, 404);
  }
  const { meta } = await c.env.DB.prepare(
    `INSERT INTO tests (user_id, content_id, test_type, status, start_date, end_date, notes)
     VALUES (?, ?, ?, COALESCE(?, 'inconclusive'), ?, ?, ?)`
  )
    .bind(userId, contentId, test_type, status ?? null, start_date ?? null, end_date ?? null, notes ?? null)
    .run();
  const testId = meta.last_row_id;

  for (const variant of variants) {
    await c.env.DB.prepare(
      'INSERT INTO test_variants (user_id, test_id, value, watch_time_share) VALUES (?, ?, ?, ?)'
    )
      .bind(userId, testId, variant.value, variant.watch_time_share ?? null)
      .run();
  }

  const test = await c.env.DB.prepare('SELECT * FROM tests WHERE id = ? AND user_id = ?')
    .bind(testId, userId)
    .first();
  const { results: savedVariants } = await c.env.DB.prepare(
    'SELECT * FROM test_variants WHERE test_id = ? AND user_id = ? ORDER BY created_at'
  )
    .bind(testId, userId)
    .all();
  return c.json({ ...test, variants: savedVariants }, 201);
});

app.put('/api/tests/:id', async (c) => {
  const { userId } = c.var.tenant;
  const id = c.req.param('id');
  const existing = await c.env.DB.prepare('SELECT id, test_type FROM tests WHERE id = ? AND user_id = ?')
    .bind(id, userId)
    .first<{ id: number; test_type: string }>();
  if (!existing) {
    return c.json({ error: 'not found' }, 404);
  }
  const minVariants = MIN_VARIANTS[existing.test_type] ?? 2;
  const { status, start_date, end_date, notes, variants } = await c.req.json();
  if (!Array.isArray(variants) || variants.length < minVariants || variants.some((v) => !v.value)) {
    return c.json({ error: `at least ${minVariants} variant(s) with a value are required` }, 400);
  }
  await c.env.DB.prepare(
    `UPDATE tests
     SET status = COALESCE(?, status),
         start_date = COALESCE(?, start_date),
         end_date = COALESCE(?, end_date),
         notes = COALESCE(?, notes)
     WHERE id = ? AND user_id = ?`
  )
    .bind(status ?? null, start_date ?? null, end_date ?? null, notes ?? null, id, userId)
    .run();

  // Variants are always replaced wholesale rather than diffed, since edits
  // come from the UI as a full variant list (add/remove/edit all collapse
  // into one submit).
  await c.env.DB.prepare('DELETE FROM test_variants WHERE test_id = ? AND user_id = ?').bind(id, userId).run();
  for (const variant of variants) {
    await c.env.DB.prepare(
      'INSERT INTO test_variants (user_id, test_id, value, watch_time_share) VALUES (?, ?, ?, ?)'
    )
      .bind(userId, id, variant.value, variant.watch_time_share ?? null)
      .run();
  }

  const test = await c.env.DB.prepare('SELECT * FROM tests WHERE id = ? AND user_id = ?').bind(id, userId).first();
  const { results: savedVariants } = await c.env.DB.prepare(
    'SELECT * FROM test_variants WHERE test_id = ? AND user_id = ? ORDER BY created_at'
  )
    .bind(id, userId)
    .all();
  return c.json({ ...test, variants: savedVariants });
});

app.delete('/api/tests/:id', async (c) => {
  const { userId } = c.var.tenant;
  const id = c.req.param('id');
  const { meta } = await c.env.DB.prepare('DELETE FROM tests WHERE id = ? AND user_id = ?')
    .bind(id, userId)
    .run();
  if (meta.changes === 0) {
    return c.json({ error: 'not found' }, 404);
  }
  return c.body(null, 204);
});

app.post('/api/sync/youtube', async (c) => {
  if (!c.var.tenant.uploadsPlaylistId) {
    return c.json({ error: 'Connect your YouTube channel first.' }, 409);
  }
  try {
    const result = await syncYouTubeUploads(c.env.DB, c.env.YOUTUBE_API_KEY, c.var.tenant);
    return c.json(result);
  } catch (err) {
    if (err instanceof UpstreamUnreachableError) {
      return c.json({ error: err.message, code: 'offline' }, 503);
    }
    return c.json({ error: err instanceof Error ? err.message : 'sync failed' }, 502);
  }
});

app.route('/api/plans', planner);
app.route('/api/connectivity', connectivity);
app.route('/api/test-log', testLog);
app.route('/api/plans', planDoc);
app.route('/api/plans', planParts);
app.route('/api/plans', planFieldsheet);
app.route('/api/plans', planLink);
app.route('/api/account', account);
app.route('/api/ctr-health', ctrHealth);
app.route('/auth', auth);

// With sign-in on, pages (not scripts or styles, which hold no data) need a
// session, and a channel still being backfilled shows its progress first.
app.get('*', async (c) => {
  if (!authEnabled(c.env)) return c.env.ASSETS.fetch(c.req.raw);
  const { pathname, searchParams } = new URL(c.req.url);
  const isPage = pathname.endsWith('.html') || !pathname.split('/').pop()!.includes('.');
  if (!isPage) return c.env.ASSETS.fetch(c.req.raw);

  if (pathname !== '/login' && pathname !== '/login.html') {
    const session = authProblems(c.env).length === 0 ? await readSession(c.env, c.req.raw) : null;
    if (!session) return c.redirect('/login', 302);
    if (pathname === '/' && !searchParams.has('skip')) {
      const pending = await c.env.DB.prepare(
        `SELECT 1 FROM youtube_connections WHERE user_id = ? AND backfill_done = 0 AND status = 'active'`
      )
        .bind(session.userId)
        .first();
      if (pending) return c.redirect('/account', 302);
    }
  }
  const asset = await c.env.ASSETS.fetch(c.req.raw);
  const page = new Response(asset.body, asset);
  page.headers.set('X-Frame-Options', 'DENY');
  page.headers.set('Content-Security-Policy', "frame-ancestors 'none'");
  page.headers.set('Cache-Control', 'no-store');
  return page;
});

export { app };

export default {
  fetch: app.fetch,
  async scheduled(event: ScheduledEvent, env: Bindings, _ctx: ExecutionContext) {
    if (event.cron === ANALYTICS_CRON) {
      await runScheduledAnalytics(env);
      return;
    }
    // One tenant's failure must not stop the others, but should still surface.
    const failures: unknown[] = [];
    for (const tenant of await listTenants(env)) {
      try {
        await syncYouTubeUploads(env.DB, env.YOUTUBE_API_KEY, tenant);
      } catch (err) {
        failures.push(err);
      }
    }
    if (failures.length > 0) throw failures[0];
  },
};
