import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from './index';
import { applyChecks, MAX_CHECKS } from './plan-doc';
import { applySchema } from './test-schema';

beforeAll(async () => {
  await applySchema(env.DB);
});

beforeEach(async () => {
  await env.DB.exec('DELETE FROM videos');
});

function call(method: string, path: string, body?: unknown) {
  const raw = typeof body === 'string' ? body : body === undefined ? undefined : JSON.stringify(body);
  return app.request(path, { method, headers: { 'Content-Type': 'application/json' }, body: raw }, env);
}

async function create() {
  const res = await call('POST', '/api/plans', { working_title: 'Sample' });
  return (await res.json()) as any;
}

const read = async (id: string) => (await (await call('GET', `/api/plans/${id}`)).json()) as any;

describe('saving the plan document', () => {
  it('replaces the document and bumps the version', async () => {
    const plan = await create();
    const doc = plan.doc;
    doc.description_draft = 'Draft';
    doc.tags = ['travel'];
    doc.chapters = [{ id: 'ch_1', label: 'Intro' }];

    const res = await call('PUT', `/api/plans/${plan.id}/doc`, { base_version: 1, doc });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ plan_version: 2 });
    const saved = await read(plan.id);
    expect(saved.plan_version).toBe(2);
    expect(saved.doc).toEqual(doc);
  });

  it('409s a stale version with the current document, writing nothing', async () => {
    const plan = await create();
    const first = structuredClone(plan.doc);
    first.description_draft = 'first';
    await call('PUT', `/api/plans/${plan.id}/doc`, { base_version: 1, doc: first });

    const res = await call('PUT', `/api/plans/${plan.id}/doc`, { base_version: 1, doc: plan.doc });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ plan_version: 2, doc: first });
    expect((await read(plan.id)).doc).toEqual(first);
  });

  it('rejects bad requests and bad documents', async () => {
    const plan = await create();
    const put = (body: unknown) => call('PUT', `/api/plans/${plan.id}/doc`, body);
    const changed = (edit: (doc: any) => void) => {
      const doc = structuredClone(plan.doc);
      edit(doc);
      return { base_version: 1, doc };
    };
    const bad: unknown[] = [
      'nope',
      { doc: plan.doc },
      { base_version: '1', doc: plan.doc },
      { base_version: 1 },
      changed((d) => (d.schema = 2)),
      changed((d) => (d.hook_beats = {})),
      changed((d) => d.prepublish.push('text')),
      changed((d) => d.prepublish.push({ text: 'no id' })),
      changed((d) => (d.hook_beats[0].id = 'has space')),
      changed((d) => (d.hook_beats[0].script = 4)),
      changed((d) => (d.sections[0].target_sec = -1)),
      changed((d) => delete d.sections[0].shots),
      changed((d) => (d.sections[0].talking_points = null)),
      changed((d) => (d.sections[0].shots[0].kind = 'drone')),
      changed((d) => (d.sections[0].shots[0].role = 'other')),
      changed((d) => (d.sections[0].shots[0].checked = 'yes')),
      changed((d) => (d.description_draft = 1)),
      changed((d) => (d.tags = [1])),
      changed((d) => (d.hook_beats[1].id = d.prepublish[0].id)),
      changed((d) => (d.extra = [[[[[[[[[[[[[[1]]]]]]]]]]]]]])),
    ];
    for (const body of bad) expect((await put(body)).status, JSON.stringify(body)).toBe(400);
    expect((await put(changed((d) => (d.description_draft = 'x'.repeat(200_000))))).status).toBe(413);
    expect((await read(plan.id)).plan_version).toBe(1);
    expect((await call('PUT', '/api/plans/nope/doc', { base_version: 1, doc: plan.doc })).status).toBe(404);
  });
});

describe('checkbox updates', () => {
  it('merges by item id, counts unknown ids and keeps everything else', async () => {
    const plan = await create();
    const beat = plan.doc.hook_beats[0].id;
    const shot = plan.doc.sections[0].shots[0].id;
    const item = plan.doc.prepublish[0].id;

    const res = await call('PATCH', `/api/plans/${plan.id}/checks`, [
      { id: beat, checked: true },
      { id: shot, checked: true, checked_at: '2027-01-02T03:04:05.000Z' },
      { id: item, checked: true, checked_at: null },
      { id: 'sh_gone', checked: true },
      // A section has no checkbox.
      { id: plan.doc.sections[0].id, checked: true },
    ]);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ previous_version: 1, plan_version: 2, updated: 3, unknown: 2 });

    const { doc } = await read(plan.id);
    expect(doc.sections[0].shots[0]).toEqual({
      ...plan.doc.sections[0].shots[0],
      checked: true,
      checked_at: '2027-01-02T03:04:05.000Z',
    });
    expect(doc.hook_beats[0].checked_at).toMatch(/^\d{4}-/);
    expect(doc.prepublish[0].checked).toBe(true);
    expect(doc.prepublish).toHaveLength(plan.doc.prepublish.length);
    expect(doc.sections).toHaveLength(plan.doc.sections.length);

    // Sending the same state again writes nothing and keeps the first time.
    const again = await call('PATCH', `/api/plans/${plan.id}/checks`, [{ id: shot, checked: true }]);
    expect(await again.json()).toEqual({ previous_version: 2, plan_version: 2, updated: 1, unknown: 0 });

    await call('PATCH', `/api/plans/${plan.id}/checks`, [{ id: shot, checked: false }]);
    expect((await read(plan.id)).doc.sections[0].shots[0]).toMatchObject({ checked: false, checked_at: null });
  });

  it('makes a document save from before the tick conflict', async () => {
    const plan = await create();
    await call('PATCH', `/api/plans/${plan.id}/checks`, [{ id: plan.doc.prepublish[0].id, checked: true }]);
    const res = await call('PUT', `/api/plans/${plan.id}/doc`, { base_version: 1, doc: plan.doc });
    expect(res.status).toBe(409);
  });

  it('copes with a template that left lists out', async () => {
    const plan = await create();
    await env.DB.prepare(`UPDATE videos SET plan_json = '{"schema":1,"sections":[{"id":"s_1"}]}' WHERE id = ?`)
      .bind(plan.id)
      .run();
    const res = await call('PATCH', `/api/plans/${plan.id}/checks`, [{ id: 'x', checked: true }]);
    expect(await res.json()).toMatchObject({ unknown: 1, updated: 0 });
    await env.DB.prepare(`UPDATE videos SET plan_json = '{}' WHERE id = ?`).bind(plan.id).run();
    expect((await call('PATCH', `/api/plans/${plan.id}/checks`, [{ id: 'x', checked: true }])).status).toBe(200);
  });

  it('rejects bad input', async () => {
    const plan = await create();
    const bad: unknown[] = [
      'nope',
      {},
      [],
      [null],
      [{ checked: true }],
      [{ id: 'a', checked: 1 }],
      [{ id: 'a', checked: true, checked_at: 5 }],
      [{ id: 'a', checked: true, checked_at: 'x'.repeat(41) }],
      Array.from({ length: MAX_CHECKS + 1 }, () => ({ id: 'a', checked: true })),
    ];
    for (const body of bad) {
      expect((await call('PATCH', `/api/plans/${plan.id}/checks`, body)).status).toBe(400);
    }
    expect((await call('PATCH', '/api/plans/nope/checks', [{ id: 'a', checked: true }])).status).toBe(404);
  });

  it('gives up, without writing, on a plan that keeps changing', async () => {
    const plan = await create();
    const check = { id: plan.doc.prepublish[0].id, checked: true };
    // Every read is followed by someone else's write.
    const busy = {
      prepare(sql: string) {
        const statement = env.DB.prepare(sql);
        if (!sql.startsWith('SELECT plan_json')) return statement;
        return {
          bind: (...args: unknown[]) => ({
            first: async () => {
              const row = await statement.bind(...args).first();
              await env.DB.prepare('UPDATE videos SET plan_version = plan_version + 1').run();
              return row;
            },
          }),
        };
      },
    } as unknown as D1Database;
    expect(await applyChecks(busy, 'dalton', plan.id, [check])).toBe('conflict');
    expect((await read(plan.id)).doc.prepublish[0].checked).toBe(false);

    const res = await app.request(
      `/api/plans/${plan.id}/checks`,
      { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify([check]) },
      { ...env, DB: busy }
    );
    expect(res.status).toBe(503);
  });
});
