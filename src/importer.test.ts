// The one-time markdown importer (scripts/import-plans.mjs), run against made-up
// files and the real routes. Nothing leaves the test worker.
import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import planFile from '../scripts/fixtures/importer/Lantern_Cove_Vlog_Plan.md?raw';
import lightFile from '../scripts/fixtures/importer/Pebble_Road_Vlog_Plan.md?raw';
import trackerFile from '../scripts/fixtures/importer/Video_Review_Tracker.md?raw';
import {
  counts,
  findExisting,
  importRecords,
  localOrigin,
  parseFiles,
  parsePlan,
  rangeSeconds,
  splitShots,
  targetLength,
} from '../scripts/import-plans-lib.mjs';
import { app } from './index';
import { validateDoc } from './plan-doc';
import { applySchema } from './test-schema';

beforeAll(async () => {
  await applySchema(env.DB);
});

beforeEach(async () => {
  await env.DB.exec('DELETE FROM videos'); // cascades to the plan child tables
});

const URL_ = 'http://localhost:8787';
const files = [
  { name: 'Pebble_Road_Vlog_Plan.md', text: lightFile },
  { name: 'Video_Review_Tracker.md', text: trackerFile },
  { name: 'Lantern_Cove_Vlog_Plan.md', text: planFile },
  { name: 'Vlog_Plan_Template.md', text: '# [Trip] Vlog' },
  { name: 'notes.md', text: 'private' },
];

// Stands in for fetch, sending each request to the app in this worker.
const local = (url: string, init: RequestInit) => {
  const { redirect, ...rest } = init;
  expect(redirect).toBe('error');
  return app.request(url.replace(URL_, ''), rest, env);
};

const get = async (path: string) => (await app.request(path, {}, env)).json() as Promise<any>;
const plans = () => get('/api/plans?status=all');
const read = async (title: string) => {
  const row = (await plans()).find((p: any) => p.working_title === title);
  return get(`/api/plans/${row.id}`);
};

describe('the target must be this machine', () => {
  it('accepts loopback addresses only', () => {
    expect(localOrigin('http://localhost:8787/plans')).toBe(URL_);
    expect(localOrigin('http://127.0.0.1:9000')).toBe('http://127.0.0.1:9000');
    expect(localOrigin('http://[::1]:8787')).toBe('http://[::1]:8787');
    for (const bad of [
      'https://ariadne.example.com',
      'http://localhost.example.com',
      'http://127.0.0.1.example.com',
      'http://localhost@example.com',
      'ftp://localhost',
      'localhost:8787',
      'nonsense',
    ]) {
      expect(() => localOrigin(bad)).toThrow();
    }
  });

  it('never sends a request anywhere else', async () => {
    const fetcher = vi.fn();
    await expect(importRecords([], 'https://example.com', fetcher)).rejects.toThrow('refusing');
    await expect(findExisting([], 'https://example.com', fetcher)).rejects.toThrow('refusing');
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('small parsers', () => {
  it('reads time ranges and target lengths', () => {
    expect(rangeSeconds('The launch (0:30 to 3:00)')).toBe(150);
    expect(rangeSeconds('(~5:00 to 9:00)')).toBe(240);
    expect(rangeSeconds('Day 2 midday')).toBe(0);
    expect(targetLength('Target length: 10 to 14 min.')).toBe(720);
    expect(targetLength('Target length: ~20 min')).toBe(1200);
    expect(targetLength('no length here')).toBeNull();
  });

  it('splits a shot list without breaking brackets, quotes or numbers', () => {
    expect(splitShots('the boat (oars, snacks), a "go, go" moment, 1,000 gulls, and the dock. Hold on it.')).toEqual([
      'The boat (oars, snacks)',
      'A "go, go" moment',
      '1,000 gulls',
      'The dock',
      'Hold on it',
    ]);
  });
});

describe('parsing a plan file', () => {
  const plan = parsePlan('Lantern_Cove_Vlog_Plan.md', planFile);

  it('produces a document the app accepts', () => {
    expect(validateDoc(plan.doc)).toBeNull();
    expect(plan.fields).toEqual({
      working_title: 'Lantern Cove Vlog',
      status: 'planning',
      target_length_sec: 720,
      one_line_idea: 'rowing to a lighthouse that does not exist.',
      storyline_1: 'get there and back.',
      storyline_2: 'neither of us can steer.',
      audience_note: 'mostly first-time viewers.',
    });
    expect(plan.doc.import_source).toBe(planFile);
  });

  it('maps segments, day stops and the outro to sections', () => {
    expect(plan.doc.sections.map((s: any) => [s.name, s.target_sec])).toEqual([
      ['The launch', 150],
      ['The lighthouse', 0],
      ['Outro', 0],
      ['Thumbnail frames', 0],
    ]);
    const [launch, lighthouse, outro, frames] = plan.doc.sections;
    expect(launch.shots.map((s: any) => [s.kind, s.text])).toEqual([
      ['vlog', 'Loading the boat (the oars, the snacks, both bags)'],
      ['vlog', 'Pushing off'],
      ['vlog', 'The first splash'],
      ['broll', 'Gulls'],
      ['broll', 'Wet rope'],
    ]);
    expect(launch.transition_note).toBe('"Now we just have to steer."');
    expect(lighthouse.talking_points.map((p: any) => p.text)).toEqual([
      '(the lamp) the lamp has 1,000 imaginary watts, give or take.',
      'There was never a keeper.',
      'That has not stopped the rumours.',
    ]);
    expect(outro.talking_points[0].text).toBe('"Would you row this? Tell us below."');
    expect(frames.shots[0]).toMatchObject({ role: 'thumbnail_frame', must_get: true });
  });

  it('maps the hook, packaging and checklist', () => {
    expect(plan.doc.hook_beats.map((b: any) => b.script)).toEqual([
      '"That is the lighthouse."',
      '"We have rowed exactly once before."',
      '"One of us is not coming back dry."',
    ]);
    expect(plan.titles).toEqual([
      { text: 'Rowing to Lantern Cove', is_test_candidate: true },
      { text: 'Is Lantern Cove Real?', is_test_candidate: true },
      { text: 'A Day of Bad Rowing', is_test_candidate: false },
    ]);
    expect(plan.keywords[0]).toMatchObject({ keyword: 'lantern cove', score: 90, volume: 'Good', is_anchor: true });
    expect(plan.thumbnails.map((t: any) => t.overlay_text)).toEqual(['IS IT REAL?', 'The invented lighthouse at dusk.']);
    expect(plan.doc.tags).toEqual(['lantern cove', 'rowing', 'made up places']);
    expect(plan.doc.description_draft).toBe('We rowed to an invented lighthouse.\n\nNew videos on no particular day.');
    expect(plan.doc.prepublish.map((p: any) => p.checked)).toEqual([true, false]);
    expect(plan.unmapped).toEqual(['Weather plan']);
    expect(plan.warnings).toEqual([]);
  });

  it('makes what it can of a light plan and says what is missing', () => {
    const light = parsePlan('Pebble_Road_Vlog_Plan.md', lightFile);
    expect(light.fields.status).toBe('editing');
    expect(counts(light)).toMatchObject({ sections: 2, shots: 0, titles: 2, hook_beats_filled: 1 });
    expect(light.warnings).toHaveLength(4);
  });

  it('copes with a file that has none of the template', () => {
    const empty = parsePlan('Odd_Vlog_Plan.md', 'just a line');
    expect(validateDoc(empty.doc)).toBeNull();
    expect(empty.fields.working_title).toBe('Odd Vlog Plan');
    expect(empty.warnings).toContain('no sections found');
  });
});

describe('parsing the folder', () => {
  const { records, skipped, hasTracker } = parseFiles(files);

  it('takes plan files and the tracker, back catalogue first', () => {
    expect(hasTracker).toBe(true);
    expect(skipped).toEqual(['notes.md', 'Vlog_Plan_Template.md']);
    expect(records.map((r) => r.fields.working_title)).toEqual([
      'Frozen Pond Picnic',
      'Kite Failure',
      'Soup Tour',
      'Lantern Cove Vlog',
      'Pebble Road Drive Vlog',
    ]);
  });

  it('gives published videos their date and review notes', () => {
    const [pond, kite, soup] = records;
    expect(pond.fields).toMatchObject({ status: 'live', actual_live_date: '2025-01-03' });
    expect(pond.doc.sections[0].talking_points[0].text).toBe('Length: 8:00, Views: 10');
    expect(kite.fields).toMatchObject({ status: 'live', actual_live_date: '2025-01-10' });
    expect(kite.doc.sections[0].name).toBe('Review notes');
    expect(kite.doc.sections[0].talking_points).toHaveLength(3);
    expect(soup.fields).toEqual({ working_title: 'Soup Tour', status: 'scheduled', target_post_date: '2025-01-17' });
  });
});

describe('importing', () => {
  it('creates every record with its parts', async () => {
    const results = await importRecords(parseFiles(files).records, URL_, local);
    expect(results.map((r) => r.outcome)).toEqual(Array(5).fill('created'));
    expect(await plans()).toHaveLength(5);

    const plan = await read('Lantern Cove Vlog');
    expect(plan).toMatchObject({ status: 'planning', target_length_sec: 720 });
    expect(plan.titles.map((t: any) => t.position)).toEqual([1, 2, 3]);
    expect(plan.keywords).toHaveLength(2);
    expect(plan.thumbnails).toHaveLength(2);
    expect(plan.doc.import_key).toBe('plan:Lantern_Cove_Vlog_Plan.md');
    expect((await read('Kite Failure')).actual_live_date).toBe('2025-01-10');
  });

  it('does not duplicate on a second run, even after a rename', async () => {
    const { records } = parseFiles(files);
    await importRecords(records, URL_, local);
    const { id } = await read('Lantern Cove Vlog');
    await app.request(`/api/plans/${id}`, { method: 'PUT', body: JSON.stringify({ working_title: 'Renamed' }) }, env);

    const again = await importRecords(parseFiles(files).records, URL_, local);
    expect(again.map((r) => r.outcome)).toEqual(Array(5).fill('skipped (imported)'));
    expect(await plans()).toHaveLength(5);
  });

  it('leaves a plan made by hand with the same title alone', async () => {
    await app.request('/api/plans', { method: 'POST', body: '{"working_title":"lantern cove vlog"}' }, env);
    const found = await findExisting(parseFiles(files).records, URL_, local);
    expect(found).toEqual([null, null, null, 'same title', null]);
  });

  it('removes a half-made record so a re-run can retry it', async () => {
    const { records } = parseFiles(files);
    const failing = (url: string, init: RequestInit) =>
      url.endsWith('/keywords')
        ? Promise.resolve(Response.json({ error: 'keyword is not valid' }, { status: 400 }))
        : local(url, init);

    const results = await importRecords(records, URL_, failing);
    const failed = results.filter((r) => r.outcome === 'failed');
    expect(failed).toHaveLength(1);
    expect(failed[0].error).toContain('400 keyword is not valid');
    expect(await plans()).toHaveLength(4);

    const retry = await importRecords(records, URL_, local);
    expect(retry.filter((r) => r.outcome === 'created')).toHaveLength(1);
    expect(await plans()).toHaveLength(5);
  });

  it('says so if the clean-up fails too', async () => {
    const failing = (url: string, init: RequestInit) =>
      init.method === 'DELETE' || init.method === 'PUT'
        ? Promise.resolve(new Response('broken', { status: 500 }))
        : local(url, init);
    const [result] = await importRecords(parseFiles(files).records.slice(0, 1), URL_, failing);
    expect(result.error).toContain('was left behind');
  });
});
