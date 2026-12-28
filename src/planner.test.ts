import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from './index';
import { PLAN_STATUSES } from './planner';
import { applySchema } from './test-schema';

beforeAll(async () => {
  await applySchema(env.DB);
});

beforeEach(async () => {
  await env.DB.exec('DELETE FROM videos'); // cascades to the plan child tables
  await env.DB.exec('DELETE FROM plan_templates WHERE user_id IS NOT NULL');
  await env.DB.exec('DELETE FROM youtube_videos');
});

function call(method: string, path: string, body?: unknown) {
  const raw = typeof body === 'string' ? body : body === undefined ? undefined : JSON.stringify(body);
  return app.request(path, { method, headers: { 'Content-Type': 'application/json' }, body: raw }, env);
}

async function create(working_title: string, extra: Record<string, unknown> = {}) {
  const res = await call('POST', '/api/plans', { working_title, ...extra });
  expect(res.status).toBe(201);
  return (await res.json()) as any;
}

async function list(query = '') {
  const res = await call('GET', `/api/plans${query}`);
  expect(res.status).toBe(200);
  return (await res.json()) as any[];
}

const titles = async (query = '') => (await list(query)).map((p) => p.working_title);

// Every item id in a plan document.
function itemIds(doc: any): string[] {
  return [
    ...doc.hook_beats,
    ...doc.sections,
    ...doc.sections.flatMap((s: any) => [...s.talking_points, ...s.shots]),
    ...doc.prepublish,
  ].map((item) => item.id);
}

describe('creating and reading plans', () => {
  it('clones the default template with unique item ids', async () => {
    const first = await create('  Halifax food tour  ', { location: 'Halifax', disclosure_flag: true });
    const second = await create('Second');

    expect(first).toMatchObject({
      working_title: 'Halifax food tour',
      status: 'idea',
      location: 'Halifax',
      disclosure_flag: 1,
      sequence_pos: 1,
      titles: [],
      keywords: [],
      thumbnails: [],
    });
    expect(second.sequence_pos).toBe(2);
    expect(first.doc.hook_beats).toHaveLength(3);
    expect(first.doc.sections.length).toBeGreaterThan(0);
    expect(first.doc.prepublish.length).toBeGreaterThan(0);
    const roles = first.doc.sections.flatMap((s: any) => s.shots.map((shot: any) => shot.role));
    expect(roles).toEqual(expect.arrayContaining(['thumbnail_frame', 'payoff_reaction']));

    const ids = [...itemIds(first.doc), ...itemIds(second.doc)];
    expect(ids.every((id) => /^(hb|s|tp|sh|pp)_[0-9a-f]{12}$/.test(id))).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    expect((await (await call('GET', `/api/plans/${first.id}`)).json() as any).doc).toEqual(first.doc);
  });

  it('can clone your own template', async () => {
    await env.DB.prepare(
      `INSERT INTO plan_templates (id, user_id, name, structure_json)
       VALUES ('mine', 'dalton', 'Mine', '{"schema":1,"extras":[{"text":"x"}],"tags":["a"]}')`
    ).run();
    const plan = await create('From mine', { template_id: 'mine', status: 'planning' });
    expect(plan.status).toBe('planning');
    expect(plan.doc.tags).toEqual(['a']);
    expect(plan.doc.extras[0].id).toMatch(/^it_/);
  });

  it('rejects bad input', async () => {
    const bad: unknown[] = [
      'not json',
      '[]',
      {},
      { working_title: '   ' },
      { working_title: 'x', status: 'published' },
      { working_title: 'x', location: 5 },
      { working_title: 'x', target_post_date: 'next week' },
      { working_title: 'x', target_length_sec: -1 },
      { working_title: 'x', disclosure_flag: 'yes' },
    ];
    for (const body of bad) {
      expect((await call('POST', '/api/plans', body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await call('POST', '/api/plans', { working_title: 'x', template_id: 'nope' })).status).toBe(404);
    expect(await list('?status=all')).toEqual([]);
    expect((await call('GET', '/api/plans/nope')).status).toBe(404);
  });
});

describe('listing plans', () => {
  it('leaves out the document and images, and hides archived plans by default', async () => {
    await create('Active');
    await create('Killed', { status: 'archived' });

    const [row] = await list();
    expect(row).not.toHaveProperty('plan_json');
    expect(row).not.toHaveProperty('doc');
    expect(await titles()).toEqual(['Active']);
    expect(await titles('?status=archived')).toEqual(['Killed']);
    expect(await titles('?status=all')).toEqual(['Active', 'Killed']);
    expect((await call('GET', '/api/plans?status=nope')).status).toBe(400);
  });

  it('accepts all seven statuses as filters', async () => {
    for (const status of PLAN_STATUSES) await create(status, { status });
    for (const status of PLAN_STATUSES) expect(await titles(`?status=${status}`)).toEqual([status]);
  });

  it('searches title, location, region, idea, status and keywords, ignoring case', async () => {
    const tagged = await create('Alpha', { location: 'Lunenburg', region: 'Nova Scotia' });
    await create('Bravo', { one_line_idea: '100% lobster', status: 'filming' });
    await env.DB.prepare(`INSERT INTO plan_keywords (video_id, keyword) VALUES (?, 'road trip')`)
      .bind(tagged.id)
      .run();

    expect(await titles('?q=ALPH')).toEqual(['Alpha']);
    expect(await titles('?q=lunen')).toEqual(['Alpha']);
    expect(await titles('?q=scotia')).toEqual(['Alpha']);
    expect(await titles('?q=road%20trip')).toEqual(['Alpha']);
    expect(await titles('?q=100%25')).toEqual(['Bravo']);
    expect(await titles('?q=filming')).toEqual(['Bravo']);
    expect(await titles('?q=_')).toEqual([]);
    expect(await titles('?q=alpha&status=filming')).toEqual([]);
  });
});

describe('updating and deleting plans', () => {
  it('updates only the fields sent, and clears them on null or empty', async () => {
    const plan = await create('Old', { location: 'Halifax', target_post_date: '2027-01-05' });

    const res = await call('PUT', `/api/plans/${plan.id}`, {
      working_title: 'New',
      status: 'live',
      actual_live_date: '2027-01-09',
      target_length_sec: 720,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      working_title: 'New',
      status: 'live',
      location: 'Halifax',
      target_post_date: '2027-01-05',
      actual_live_date: '2027-01-09',
      target_length_sec: 720,
    });

    const cleared = await call('PUT', `/api/plans/${plan.id}`, {
      location: '',
      target_post_date: null,
      actual_live_date: '',
      target_length_sec: null,
      disclosure_flag: 0,
    });
    expect(await cleared.json()).toMatchObject({
      location: null,
      target_post_date: null,
      actual_live_date: null,
      target_length_sec: null,
    });
  });

  it('ignores columns the client may not set', async () => {
    const plan = await create('Mine');
    const res = await call('PUT', `/api/plans/${plan.id}`, { user_id: 'other', youtube_video_id: 'x', plan_json: '{}' });
    expect(res.status).toBe(400);
    expect(await titles()).toEqual(['Mine']);
  });

  it('rejects bad updates', async () => {
    const plan = await create('Mine');
    expect((await call('PUT', `/api/plans/${plan.id}`, 'nope')).status).toBe(400);
    expect((await call('PUT', `/api/plans/${plan.id}`, { working_title: '' })).status).toBe(400);
    expect((await call('PUT', '/api/plans/nope', { working_title: 'x' })).status).toBe(404);
  });

  it('deletes a plan and its child rows', async () => {
    const plan = await create('Doomed');
    await env.DB.prepare(`INSERT INTO plan_keywords (video_id, keyword) VALUES (?, 'k')`).bind(plan.id).run();

    expect((await call('DELETE', `/api/plans/${plan.id}`)).status).toBe(204);
    expect((await call('DELETE', `/api/plans/${plan.id}`)).status).toBe(404);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM plan_keywords').first('n')).toBe(0);
  });

  it('keeps a plan when its linked YouTube video is deleted', async () => {
    await env.DB.prepare(`INSERT INTO youtube_videos (video_id, title) VALUES ('yt1', 'Published')`).run();
    const plan = await create('Published', { status: 'live' });
    await env.DB.prepare(`UPDATE videos SET youtube_video_id = 'yt1' WHERE id = ?`).bind(plan.id).run();

    expect((await call('DELETE', '/api/content/yt1')).status).toBe(204);
    expect((await list())[0].youtube_video_id).toBeNull();
  });
});

describe('reordering plans', () => {
  async function three() {
    return [await create('A'), await create('B'), await create('C')];
  }
  const move = (id: string, body: unknown) => call('POST', `/api/plans/${id}/move`, body);

  it('moves before or after another plan, changing one row', async () => {
    const [a, b, c] = await three();

    expect((await move(c.id, { before_id: a.id })).status).toBe(200);
    expect(await titles()).toEqual(['C', 'A', 'B']);
    await move(c.id, { after_id: b.id });
    expect(await titles()).toEqual(['A', 'B', 'C']);
    await move(c.id, { before_id: b.id });
    expect(await titles()).toEqual(['A', 'C', 'B']);
    expect((await list()).map((p) => p.sequence_pos)).toEqual([1, 1.5, 2]);
  });

  it('renumbers when two positions are too close to split', async () => {
    const [a, b, c] = await three();
    await env.DB.prepare('UPDATE videos SET sequence_pos = 1 WHERE id = ?').bind(b.id).run();

    const ordered = (await list()).filter((p) => p.id !== c.id);
    await move(c.id, { after_id: ordered[0].id });

    const after = await list();
    expect(after.map((p) => p.id)).toEqual([ordered[0].id, c.id, ordered[1].id]);
    expect(after.map((p) => p.sequence_pos)).toEqual([1, 1.5, 2]);
    expect([a.id, b.id]).toContain(ordered[0].id);
  });

  it('rejects bad moves', async () => {
    const [a, b] = await three();
    for (const body of ['nope', {}, { before_id: a.id }, { before_id: b.id, after_id: b.id }, { after_id: 4 }]) {
      expect((await move(a.id, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await move(a.id, { after_id: 'nope' })).status).toBe(404);
    expect((await move('nope', { after_id: a.id })).status).toBe(404);
    expect(await titles()).toEqual(['A', 'B', 'C']);
  });
});

describe('duplicating plans', () => {
  it('copies the plan as unpublished, next to its source, with fresh ids and cleared checks', async () => {
    await env.DB.prepare(`INSERT INTO youtube_videos (video_id, title) VALUES ('yt1', 'Published')`).run();
    const source = await create('Source', {
      status: 'live',
      location: 'Halifax',
      target_post_date: '2027-01-05',
      actual_live_date: '2027-01-06',
    });
    await create('Later');

    const doc = source.doc;
    doc.prepublish[0].checked = true;
    Object.assign(doc.sections[0].shots[0], { checked: true, checked_at: '2027-01-02T00:00:00Z' });
    await env.DB.batch([
      env.DB.prepare(`UPDATE videos SET plan_json = ?, youtube_video_id = 'yt1' WHERE id = ?`).bind(
        JSON.stringify(doc),
        source.id
      ),
      env.DB.prepare(
        `INSERT INTO plan_title_variants (video_id, text, position, is_test_candidate, is_winner)
         VALUES (?, 'T', 1, 1, 1)`
      ).bind(source.id),
      env.DB.prepare(`INSERT INTO plan_keywords (video_id, keyword, is_anchor) VALUES (?, 'k', 1)`).bind(source.id),
      env.DB.prepare(`INSERT INTO plan_thumbnail_concepts (video_id, image_data, has_faces) VALUES (?, 'img', 1)`).bind(
        source.id
      ),
    ]);

    const res = await call('POST', `/api/plans/${source.id}/duplicate`);
    expect(res.status).toBe(201);
    const copy = (await res.json()) as any;

    expect(await titles()).toEqual(['Source', 'Source (copy)', 'Later']);
    expect(copy).toMatchObject({
      status: 'planning',
      location: 'Halifax',
      target_post_date: null,
      actual_live_date: null,
      youtube_video_id: null,
    });
    expect(copy.titles).toEqual([expect.objectContaining({ text: 'T', is_test_candidate: 1, is_winner: 0 })]);
    expect(copy.keywords).toEqual([expect.objectContaining({ keyword: 'k', is_anchor: 1 })]);
    expect(copy.thumbnails).toEqual([expect.objectContaining({ has_faces: 1 })]);
    expect(copy.thumbnails[0]).not.toHaveProperty('image_data');
    expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM plan_thumbnail_concepts WHERE image_data = 'img'`).first('n'))
      .toBe(2);

    expect(copy.doc.prepublish[0].checked).toBe(false);
    expect(copy.doc.sections[0].shots[0]).toMatchObject({ checked: false, checked_at: null });
    const originalIds = new Set(itemIds(doc));
    expect(itemIds(copy.doc).some((id) => originalIds.has(id))).toBe(false);
  });

  it('keeps an idea an idea, and 404s an unknown plan', async () => {
    const idea = await create('Spark');
    const copy = (await (await call('POST', `/api/plans/${idea.id}/duplicate`)).json()) as any;
    expect(copy.status).toBe('idea');
    expect((await call('POST', '/api/plans/nope/duplicate')).status).toBe(404);
  });
});
