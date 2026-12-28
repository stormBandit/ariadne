import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from './index';
import { MAX_IMAGE_CHARS } from './plan-parts';
import { applySchema } from './test-schema';

beforeAll(async () => {
  await applySchema(env.DB);
});

beforeEach(async () => {
  await env.DB.exec('DELETE FROM videos'); // cascades to the plan child tables
});

function call(method: string, path: string, body?: unknown) {
  const raw = typeof body === 'string' ? body : body === undefined ? undefined : JSON.stringify(body);
  return app.request(path, { method, headers: { 'Content-Type': 'application/json' }, body: raw }, env);
}

async function create() {
  const res = await call('POST', '/api/plans', { working_title: 'Sample' });
  return ((await res.json()) as { id: string }).id;
}

const read = async (id: string) => (await (await call('GET', `/api/plans/${id}`)).json()) as any;

async function post(path: string, body: unknown) {
  const res = await call('POST', path, body);
  expect(res.status).toBe(201);
  return (await res.json()) as any;
}

// 'hello' as a tiny stand-in for image bytes.
const IMAGE = 'data:image/jpeg;base64,aGVsbG8=';

describe('title variants', () => {
  it('are added in order, updated and deleted', async () => {
    const base = `/api/plans/${await create()}`;
    const first = await post(`${base}/titles`, { text: '  One  ' });
    const second = await post(`${base}/titles`, { text: 'Two', is_test_candidate: true });
    expect(first).toMatchObject({ text: 'One', position: 1, is_test_candidate: 0, is_winner: 0 });
    expect(second).toMatchObject({ position: 2, is_test_candidate: 1 });

    const res = await call('PUT', `${base}/titles/${second.id}`, { position: 0, is_winner: 1 });
    expect(await res.json()).toMatchObject({ text: 'Two', position: 0, is_winner: 1 });
    expect((await (await call('GET', base)).json() as any).titles.map((t: any) => t.text)).toEqual(['Two', 'One']);

    expect((await call('DELETE', `${base}/titles/${first.id}`)).status).toBe(204);
    expect((await call('DELETE', `${base}/titles/${first.id}`)).status).toBe(404);
  });
});

describe('keyword rows', () => {
  it('keeps at most one anchor per plan', async () => {
    const id = await create();
    const other = await create();
    await post(`/api/plans/${other}/keywords`, { keyword: 'elsewhere', is_anchor: 1 });
    const a = await post(`/api/plans/${id}/keywords`, {
      keyword: 'halifax',
      score: 71,
      volume: 'Good',
      competition: '',
      notes: null,
      is_anchor: true,
    });
    expect(a).toMatchObject({ score: 71, volume: 'Good', competition: null, notes: null, is_anchor: 1 });
    const b = await post(`/api/plans/${id}/keywords`, { keyword: 'lobster', is_anchor: 1 });
    const anchors = async (plan: string) => (await read(plan)).keywords.map((k: any) => k.is_anchor);
    expect(await anchors(id)).toEqual([0, 1]);

    await call('PUT', `/api/plans/${id}/keywords/${a.id}`, { is_anchor: 1 });
    expect(await anchors(id)).toEqual([1, 0]);
    expect(await anchors(other)).toEqual([1]);
    await call('PUT', `/api/plans/${id}/keywords/${b.id}`, { score: null });
    expect(await anchors(id)).toEqual([1, 0]);
  });
});

describe('thumbnail concepts', () => {
  it('returns images only from the image route', async () => {
    const id = await create();
    const base = `/api/plans/${id}/thumbnails`;
    const concept = await post(base, { image_data: IMAGE, overlay_text: 'WOW', has_faces: true });
    const blank = await post(base, {});
    expect(concept).toMatchObject({ overlay_text: 'WOW', has_faces: 1, has_image: 1 });
    expect(blank.has_image).toBe(0);
    for (const row of [concept, ...(await read(id)).thumbnails]) expect(row).not.toHaveProperty('image_data');

    const res = await call('GET', `${base}/${concept.id}/image`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/jpeg');
    expect(await res.text()).toBe('hello');
    expect((await call('GET', `${base}/${blank.id}/image`)).status).toBe(404);
    expect((await call('GET', `${base}/999999/image`)).status).toBe(404);

    const cleared = await call('PUT', `${base}/${concept.id}`, { image_data: null });
    expect(await cleared.json()).toMatchObject({ has_image: 0, overlay_text: 'WOW' });
  });

  it('refuses images that are too big or not images', async () => {
    const base = `/api/plans/${await create()}/thumbnails`;
    const bad = [
      'data:image/jpeg;base64,' + 'a'.repeat(MAX_IMAGE_CHARS),
      'data:image/svg+xml;base64,aGVsbG8=',
      'data:image/png;base64,abc',
      'https://example.com/a.jpg',
      7,
    ];
    for (const image_data of bad) expect((await call('POST', base, { image_data })).status).toBe(400);
  });
});

describe('bad input', () => {
  it('is rejected for every part', async () => {
    const id = await create();
    const base = `/api/plans/${id}`;
    const bad: [string, unknown][] = [
      ['titles', {}],
      ['titles', { text: ' ' }],
      ['titles', { text: 'x', position: 1.5 }],
      ['titles', { text: 'x', is_winner: 'yes' }],
      ['keywords', {}],
      ['keywords', { keyword: 'x', score: 101 }],
      ['keywords', { keyword: 'x', volume: 3 }],
      ['keywords', { keyword: 'x', notes: 'n'.repeat(2001) }],
      ['thumbnails', { has_faces: 2 }],
    ];
    for (const [kind, body] of bad) {
      expect((await call('POST', `${base}/${kind}`, body)).status, JSON.stringify(body)).toBe(400);
    }
    const title = await post(`${base}/titles`, { text: 'T' });
    for (const body of ['nope', {}, { text: '' }]) {
      expect((await call('PUT', `${base}/titles/${title.id}`, body)).status).toBe(400);
    }
    expect((await call('POST', `${base}/titles`, 'nope')).status).toBe(400);
    expect((await call('PUT', `${base}/titles/999999`, { text: 'x' })).status).toBe(404);
    expect((await call('POST', '/api/plans/nope/titles', { text: 'x' })).status).toBe(404);
  });
});
