import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from './index';
import * as planDoc from './plan-doc';
import { MAX_PROGRESS_IDS } from './plan-fieldsheet';
import { applySchema } from './test-schema';

beforeAll(async () => {
  await applySchema(env.DB);
});

beforeEach(async () => {
  await env.DB.exec('DELETE FROM videos');
});

function call(method: string, path: string, body?: unknown, tenant?: string) {
  const raw = typeof body === 'string' ? body : body === undefined ? undefined : JSON.stringify(body);
  return app.request(
    path,
    { method, headers: { 'Content-Type': 'application/json' }, body: raw },
    tenant ? { ...env, TENANT_ID: tenant } : env
  );
}

const doc = {
  schema: 1,
  hook_beats: [{ id: 'hb_1', label: 'Open cold', script: 'Say <hi>', shot_note: 'wide & low' }],
  sections: [
    {
      id: 's_1',
      name: 'Harbour "walk"',
      target_sec: 95,
      transition_note: 'Cut on the horn',
      talking_points: [{ id: 'tp_1', text: '</script><img src=x onerror=alert(1)>', checked: false, checked_at: null }],
      shots: [
        { id: 'sh_1', kind: 'vlog', text: 'Arrival', must_get: true, role: 'thumbnail_frame', checked: true },
        { id: 'sh_2', kind: 'broll', text: '', must_get: false, role: null, checked: false },
      ],
    },
    { id: 's_2', name: '', talking_points: [], shots: [] },
  ],
  prepublish: [{ id: 'pp_1', text: 'DESK ONLY CHECK', checked: false }],
  description_draft: 'DESK ONLY DESCRIPTION',
  tags: ['deskonlytag'],
};

async function create(fields: Record<string, unknown> = {}) {
  const res = await call('POST', '/api/plans', { working_title: "Dan's <b>Harbour</b> Day", ...fields });
  const { id } = (await res.json()) as { id: string };
  expect((await call('PUT', `/api/plans/${id}/doc`, { base_version: 1, doc })).status).toBe(200);
  await call('POST', `/api/plans/${id}/keywords`, { keyword: 'deskonlykeyword' });
  await call('POST', `/api/plans/${id}/titles`, { text: 'DESK ONLY TITLE' });
  return id;
}

const read = async (id: string) => (await (await call('GET', `/api/plans/${id}`)).json()) as any;

const progress = (planId: string, checked: unknown[], extra: Record<string, unknown> = {}) => ({
  plan_id: planId,
  export_version: 1,
  exported_at: '2026-12-27T10:00:00.000Z',
  checked,
  ...extra,
});

const importTo = (id: string, body: unknown, tenant?: string) =>
  call('POST', `/api/plans/${id}/field-sheet/import`, body, tenant);

describe('field sheet export', () => {
  it('is one file with every field item and its id, and nothing from the desk', async () => {
    const id = await create({ location: 'Old Town' });
    const res = await call('GET', `/api/plans/${id}/field-sheet`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/html');
    expect(res.headers.get('Content-Disposition')).toBe(
      'attachment; filename="field-sheet-dan-s-b-harbour-b-day.html"'
    );
    const html = await res.text();

    expect([...html.matchAll(/data-id="([^"]+)"/g)].map((m) => m[1])).toEqual(['hb_1', 'tp_1', 'sh_1', 'sh_2']);
    for (const expected of ['Old Town', 'wide &amp; low', 'Cut on the horn', '1:35', 'must get', 'thumbnail frame',
      'B-roll', 'Untitled section', `data-plan-id="${id}"`, 'data-version="1"']) {
      expect(html).toContain(expected);
    }
    expect(html).toContain('data-id="sh_1" checked>');
    expect(html).not.toMatch(/desk ?only/i);
  });

  it('escapes plan text and loads nothing from outside itself', async () => {
    const id = await create();
    const html = await (await call('GET', `/api/plans/${id}/field-sheet`)).text();
    expect(html).toContain('Dan&#39;s &lt;b&gt;Harbour&lt;/b&gt; Day');
    expect(html).toContain('&lt;/script&gt;&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('Harbour &quot;walk&quot;');
    expect(html).not.toContain('<img');
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    expect(html).not.toMatch(/<link|<iframe|\ssrc="|\shref="|url\(|@import|fetch\(|XMLHttpRequest|https?:\/\//);
    expect(html).toContain("default-src 'none'");
  });

  it('copes with a plan that has no lists, and a title with no latin letters', async () => {
    const res = await call('POST', '/api/plans', { working_title: '日本' });
    const { id } = (await res.json()) as { id: string };
    await env.DB.prepare(`UPDATE videos SET plan_json = '{"schema":1}' WHERE id = ?`).bind(id).run();
    const sheet = await call('GET', `/api/plans/${id}/field-sheet`);
    expect(sheet.headers.get('Content-Disposition')).toContain('field-sheet-plan.html');
    expect(await sheet.text()).not.toContain('data-id=');
  });

  it('404s an unknown plan and another tenant', async () => {
    const id = await create();
    expect((await call('GET', '/api/plans/nope/field-sheet')).status).toBe(404);
    const res = await call('GET', `/api/plans/${id}/field-sheet`, undefined, 'other');
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('Harbour');
  });
});

describe('field sheet import', () => {
  it('only ticks, counts unknown ids, and keeps later edits', async () => {
    const id = await create();
    const edited = structuredClone(doc);
    edited.sections[0].talking_points[0].text = 'Reworded since the export';
    await call('PUT', `/api/plans/${id}/doc`, { base_version: 2, doc: edited });

    // sh_1 is ticked in the plan but not in the file: it stays ticked.
    const res = await importTo(id, progress(id, ['hb_1', 'tp_1', 'tp_1', 'gone_1', 's_1']));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ previous_version: 3, plan_version: 4, updated: 2, unknown: 2 });

    const after = (await read(id)).doc;
    const [section] = after.sections;
    expect(after.hook_beats[0]).toMatchObject({ checked: true, checked_at: expect.any(String) });
    expect(section.talking_points[0]).toMatchObject({ text: 'Reworded since the export', checked: true });
    expect(section.shots.map((s: any) => s.checked)).toEqual([true, false]);
    expect(after.sections).toHaveLength(2);
    expect(after.prepublish[0].checked).toBe(false);
  });

  it('changes nothing the second time', async () => {
    const id = await create();
    await importTo(id, progress(id, ['tp_1']));
    const first = await read(id);
    const res = await importTo(id, progress(id, ['tp_1']));
    expect(await res.json()).toMatchObject({ previous_version: 3, plan_version: 3, updated: 1, unknown: 0 });
    expect((await read(id)).doc).toEqual(first.doc);
    expect((await importTo(id, progress(id, []))).status).toBe(200);
  });

  it('rejects files that are not progress for this plan', async () => {
    const id = await create();
    const bad: unknown[] = [
      'not json',
      [],
      {},
      progress(id, ['tp_1'], { plan_id: 7 }),
      progress(id, [1]),
      { ...progress(id, []), checked: 'tp_1' },
      progress(id, ['tp_1'], { export_version: 2 }),
      progress('another-plan', ['tp_1']),
      progress(id, Array.from({ length: MAX_PROGRESS_IDS + 1 }, (_, i) => `x${i}`)),
    ];
    for (const body of bad) {
      const res = await importTo(id, body);
      expect(res.status, JSON.stringify(body).slice(0, 80)).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBeTruthy();
    }
    expect((await read(id)).plan_version).toBe(2);
  });

  it('404s an unknown plan and another tenant, leaving the plan alone', async () => {
    const id = await create();
    expect((await importTo('nope', progress('nope', ['tp_1']))).status).toBe(404);
    expect((await importTo(id, progress(id, ['tp_1']), 'other')).status).toBe(404);
    expect((await read(id)).plan_version).toBe(2);
  });

  it('asks for a retry if the plan keeps changing', async () => {
    const id = await create();
    const spy = vi.spyOn(planDoc, 'applyChecks').mockResolvedValueOnce('conflict');
    const res = await importTo(id, progress(id, ['tp_1']));
    spy.mockRestore();
    expect(res.status).toBe(503);
  });
});
