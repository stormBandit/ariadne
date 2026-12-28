import { env, fetchMock } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from './index';
import { autoLinkPlan } from './plan-link';
import { applySchema } from './test-schema';
import { syncYouTubeUploads } from './youtube';

const IMAGE = 'data:image/jpeg;base64,aGVsbG8=';

beforeAll(async () => {
  await applySchema(env.DB);
});

beforeEach(async () => {
  for (const table of ['videos', 'test_variants', 'tests', 'video_thumbnails', 'youtube_videos']) {
    await env.DB.exec(`DELETE FROM ${table}`);
  }
});

function call(method: string, path: string, body?: unknown, tenant?: string) {
  const raw = typeof body === 'string' ? body : body === undefined ? undefined : JSON.stringify(body);
  return app.request(
    path,
    { method, headers: { 'Content-Type': 'application/json' }, body: raw },
    tenant ? { ...env, TENANT_ID: tenant } : env
  );
}

const json = async (res: Response) => (await res.json()) as any;

async function createPlan(fields: Record<string, unknown> = {}, tenant?: string) {
  const res = await call('POST', '/api/plans', { working_title: 'Harbour day', ...fields }, tenant);
  expect(res.status).toBe(201);
  return (await json(res)).id as string;
}

async function createVideo(id: string, { title = 'Harbour day', status = 'live', user = 'dalton', date = '2026-05-04T23:00:00Z' } = {}) {
  await env.DB.prepare(
    'INSERT INTO youtube_videos (user_id, video_id, title, status, publish_date) VALUES (?, ?, ?, ?, ?)'
  )
    .bind(user, id, title, status, date)
    .run();
}

const readPlan = async (id: string, tenant?: string) => json(await call('GET', `/api/plans/${id}`, undefined, tenant));
const state = async (id: string) => json(await call('GET', `/api/plans/${id}/link`));

describe('linking', () => {
  it('offers unlinked videos of your own, title matches first', async () => {
    const id = await createPlan();
    await createVideo('newer', { title: 'Something else', date: '2026-06-01T00:00:00Z' });
    await createVideo('match', { title: '  HARBOUR DAY ' });
    await createVideo('taken');
    await createVideo('theirs', { user: 'other' });
    await call('POST', `/api/plans/${await createPlan()}/link`, { video_id: 'taken' });

    const { video, videos, tests, days_from_target } = await state(id);
    expect(video).toBeNull();
    expect(videos.map((v: any) => [v.video_id, v.title_matches])).toEqual([
      ['match', true],
      ['newer', false],
    ]);
    expect(tests).toEqual([]);
    expect(days_from_target).toBeNull();
  });

  it('makes a plan live, keeps the target date and reports how late it was', async () => {
    const id = await createPlan({ target_post_date: '2026-05-01' });
    await createVideo('v1');
    const res = await call('POST', `/api/plans/${id}/link`, { video_id: 'v1' });
    expect(await json(res)).toMatchObject({
      youtube_video_id: 'v1',
      status: 'live',
      actual_live_date: '2026-05-04',
      target_post_date: '2026-05-01',
    });
    const linked = await state(id);
    expect(linked.video.video_id).toBe('v1');
    expect(linked.videos).toEqual([]);
    expect(linked.days_from_target).toBe(3);
  });

  it('makes a plan scheduled for a video that is not public, then live once it is', async () => {
    const id = await createPlan();
    await createVideo('v1', { status: 'draft' });
    const link = async () => json(await call('POST', `/api/plans/${id}/link`, { video_id: 'v1' }));
    expect(await link()).toMatchObject({ status: 'scheduled', actual_live_date: null });
    await env.DB.exec("UPDATE youtube_videos SET status = 'live'");
    expect(await link()).toMatchObject({ status: 'live', actual_live_date: '2026-05-04' });
  });

  it('unlinks, clearing the live date and returning a live plan to editing', async () => {
    const id = await createPlan({ target_post_date: '2026-05-01' });
    await createVideo('v1');
    await call('POST', `/api/plans/${id}/link`, { video_id: 'v1' });
    const res = await call('DELETE', `/api/plans/${id}/link`);
    expect(await json(res)).toMatchObject({
      youtube_video_id: null,
      status: 'editing',
      actual_live_date: null,
      target_post_date: '2026-05-01',
    });
    expect((await call('DELETE', `/api/plans/${id}/link`)).status).toBe(404);
  });

  it('rejects bad requests and double links', async () => {
    const id = await createPlan();
    const second = await createPlan();
    await createVideo('v1');
    await createVideo('v2');
    const link = async (plan: string, body: unknown) => (await call('POST', `/api/plans/${plan}/link`, body)).status;

    expect(await link(id, 'nonsense')).toBe(400);
    expect(await link(id, {})).toBe(400);
    expect(await link('nope', { video_id: 'v1' })).toBe(404);
    expect(await link(id, { video_id: 'nope' })).toBe(404);
    expect(await link(id, { video_id: 'v1' })).toBe(200);
    expect(await link(id, { video_id: 'v2' })).toBe(409);
    expect(await link(second, { video_id: 'v1' })).toBe(409);
    expect((await call('GET', '/api/plans/nope/link')).status).toBe(404);
  });

  it('is closed to other tenants', async () => {
    const mine = await createPlan();
    const theirs = await createPlan({}, 'other');
    await createVideo('v1');
    await createVideo('v2', { user: 'other' });
    await call('POST', `/api/plans/${mine}/link`, { video_id: 'v1' });
    const before = await readPlan(mine);

    for (const [method, path, body] of [
      ['GET', `/api/plans/${mine}/link`],
      ['POST', `/api/plans/${mine}/link`, { video_id: 'v2' }],
      ['DELETE', `/api/plans/${mine}/link`],
      ['POST', `/api/plans/${mine}/promote-test`, { test_type: 'title' }],
      // Their own plan, pointed at a video that isn't theirs.
      ['POST', `/api/plans/${theirs}/link`, { video_id: 'v1' }],
    ] as Array<[string, string, unknown?]>) {
      expect((await call(method, path, body, 'other')).status, `${method} ${path}`).toBe(404);
    }
    expect(await readPlan(mine)).toEqual(before);
    expect((await readPlan(theirs, 'other')).youtube_video_id).toBeNull();
  });
});

describe('promoting candidates to a test', () => {
  async function linkedPlan() {
    const id = await createPlan();
    await createVideo('v1');
    await call('POST', `/api/plans/${id}/link`, { video_id: 'v1' });
    return id;
  }
  const add = (id: string, kind: string, body: unknown) => call('POST', `/api/plans/${id}/${kind}`, body);
  const promote = (id: string, body: unknown) => call('POST', `/api/plans/${id}/promote-test`, body);
  const tests = async () => (await json(await call('GET', '/api/content/v1'))).tests;

  it('makes a title test from the flagged titles, once', async () => {
    const id = await linkedPlan();
    await add(id, 'titles', { text: 'B title', position: 2, is_test_candidate: true });
    await add(id, 'titles', { text: 'A title', position: 1, is_test_candidate: true });
    await add(id, 'titles', { text: 'Not flagged' });

    const res = await promote(id, { test_type: 'title', start_date: '2026-05-05' });
    expect(res.status).toBe(201);
    expect(await json(res)).toMatchObject({ content_id: 'v1', variants: 2 });
    const [test] = await tests();
    expect(test).toMatchObject({ test_type: 'title', status: 'inconclusive', start_date: '2026-05-05', end_date: null });
    expect(test.variants.map((v: any) => v.value)).toEqual(['A title', 'B title']);
    expect((await state(id)).tests).toMatchObject([{ test_type: 'title', variants: 2 }]);

    expect((await promote(id, { test_type: 'title' })).status).toBe(409);
    // A different set of titles is a different test, with its own variants.
    await add(id, 'titles', { text: 'C title', position: 3, is_test_candidate: true });
    expect((await promote(id, { test_type: 'title' })).status).toBe(201);
    expect((await tests()).map((t: any) => t.variants.length).sort()).toEqual([2, 3]);
  });

  it('makes a thumbnail test from flagged concepts that have an image', async () => {
    const id = await linkedPlan();
    await add(id, 'thumbnails', { is_test_candidate: true });
    expect((await promote(id, { test_type: 'thumbnail' })).status).toBe(400);
    await add(id, 'thumbnails', { image_data: IMAGE, is_test_candidate: true });
    expect((await promote(id, { test_type: 'thumbnail' })).status).toBe(201);
    expect((await tests())[0].variants.map((v: any) => v.value)).toEqual([IMAGE]);
  });

  it('rejects bad requests, too few candidates and unlinked plans', async () => {
    const id = await linkedPlan();
    await add(id, 'titles', { text: 'Only one', is_test_candidate: true });
    const status = async (plan: string, body: unknown) => (await promote(plan, body)).status;
    expect(await status(id, 'nonsense')).toBe(400);
    expect(await status(id, { test_type: 'caption' })).toBe(400);
    expect(await status(id, { test_type: 'title', start_date: 'soon' })).toBe(400);
    expect(await status(id, { test_type: 'title' })).toBe(400);
    expect(await status('nope', { test_type: 'title' })).toBe(404);
    expect(await status(await createPlan(), { test_type: 'title' })).toBe(409);
    expect(await tests()).toEqual([]);
  });
});

describe('sync hook', () => {
  const synced = (videoId: string, title: string, status = 'live') => ({
    videoId,
    title,
    status,
    publishedAt: '2026-05-04T23:00:00Z',
  });

  it('links a matching plan in editing or scheduled, preferring scheduled', async () => {
    const editing = await createPlan({ working_title: 'Été au port', status: 'editing' });
    const scheduled = await createPlan({ working_title: 'Été au port', status: 'scheduled' });
    await createVideo('v1');
    await autoLinkPlan(env.DB, 'dalton', synced('v1', ' ÉTÉ AU PORT '));
    expect(await readPlan(scheduled)).toMatchObject({ youtube_video_id: 'v1', status: 'live', actual_live_date: '2026-05-04' });
    expect((await readPlan(editing)).youtube_video_id).toBeNull();
  });

  it('leaves alone other statuses, other titles and other tenants', async () => {
    const planning = await createPlan({ status: 'planning' });
    const different = await createPlan({ working_title: 'Harbour day two', status: 'editing' });
    const theirs = await createPlan({ status: 'editing' }, 'other');
    await createVideo('v1');
    await autoLinkPlan(env.DB, 'dalton', synced('v1', 'Harbour day'));
    for (const plan of [await readPlan(planning), await readPlan(different), await readPlan(theirs, 'other')]) {
      expect(plan.youtube_video_id).toBeNull();
    }
    expect((await json(await call('GET', '/api/plans'))).length).toBe(2);
  });

  it('never throws', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = { prepare: () => { throw new Error('D1 is down'); } } as unknown as D1Database;
    await expect(autoLinkPlan(broken, 'dalton', synced('v1', 'x'))).resolves.toBeUndefined();
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it('runs when the sync inserts a video, and only then', async () => {
    fetchMock.activate();
    fetchMock.disableNetConnect();
    const youtube = fetchMock.get('https://www.googleapis.com');
    youtube
      .intercept({ path: /\/youtube\/v3\/playlistItems/ })
      .reply(200, {
        items: [{ snippet: { title: 'Harbour day', publishedAt: '2026-05-04T23:00:00Z', resourceId: { videoId: 'v1' } } }],
      })
      .times(2);
    youtube
      .intercept({ path: /\/youtube\/v3\/videos/ })
      .reply(200, { items: [{ id: 'v1', status: { privacyStatus: 'public' } }] })
      .persist();
    fetchMock.get('https://www.youtube.com').intercept({ path: /\/shorts\// }).reply(200, '').persist();
    fetchMock.get('https://img.youtube.com').intercept({ path: /.*/ }).reply(404, '').persist();
    const tenant = { userId: 'dalton', uploadsPlaylistId: 'UUxxxx' };

    const id = await createPlan({ status: 'editing' });
    expect((await syncYouTubeUploads(env.DB, 'key', tenant)).inserted).toBe(1);
    expect(await readPlan(id)).toMatchObject({ youtube_video_id: 'v1', status: 'live' });

    // Unlinked by hand, it stays unlinked: the video is no longer new.
    await call('DELETE', `/api/plans/${id}/link`);
    await syncYouTubeUploads(env.DB, 'key', tenant);
    expect((await readPlan(id)).youtube_video_id).toBeNull();
    fetchMock.deactivate();
  });
});
