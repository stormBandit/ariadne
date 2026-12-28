import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from './index';
import { applySchema } from './test-schema';
import { MAX_IMPORT_ROWS, parseRows, topIndex } from './testlog';

beforeAll(async () => {
  await applySchema(env.DB);
});

beforeEach(async () => {
  await env.DB.exec('DELETE FROM test_variants');
  await env.DB.exec('DELETE FROM tests');
  await env.DB.exec('DELETE FROM youtube_videos');
  await addVideo('vid1', 'Coastal road trip');
  await addVideo('vid2', 'Twin title');
  await addVideo('vid3', 'Twin title');
  await addVideo('secret', 'Someone else', 'other');
});

async function addVideo(id: string, title: string, userId = 'dalton') {
  await env.DB.prepare('INSERT INTO youtube_videos (user_id, video_id, title) VALUES (?, ?, ?)')
    .bind(userId, id, title)
    .run();
}

function call(method: string, path: string, body?: unknown, tenant?: string) {
  const raw = typeof body === 'string' ? body : body === undefined ? undefined : JSON.stringify(body);
  return app.request(
    path,
    { method, headers: { 'Content-Type': 'application/json' }, body: raw },
    tenant ? { ...env, TENANT_ID: tenant } : env
  );
}

const opts = (...pairs: Array<[string, unknown?]>) => pairs.map(([value, score]) => ({ value, score }));

const entry = (extra: Record<string, unknown> = {}) => ({
  video: 'vid1',
  test_type: 'title',
  end_date: '2026-03-01',
  variants: opts(['A quiet drive', 40], ['7 stops you NEED?', '60%']),
  ...extra,
});

const log = async (tenant?: string) => (await (await call('GET', '/api/test-log', undefined, tenant)).json()) as any;

const importText = async (text: string, dry_run = false, tenant?: string) =>
  (await (await call('POST', '/api/test-log/import', { text, dry_run }, tenant)).json()) as any;

describe('parsing', () => {
  it('reads quotes, tabs, blank lines and multi-line cells', () => {
    expect(parseRows('a,"b, ""c""",d\r\n\r\ne,"f\ng"\n')).toEqual([
      { line: 1, cells: ['a', 'b, "c"', 'd'] },
      { line: 3, cells: ['e', 'f\ng'] },
    ]);
    expect(parseRows('a\tb, c\t')).toEqual([{ line: 1, cells: ['a', 'b, c', ''] }]);
  });

  it('picks a winner only when one score is strictly highest', () => {
    expect(topIndex([1, 3, null])).toBe(1);
    expect(topIndex([3, 3, 1])).toBe(-1);
    expect(topIndex([1, 3, 3])).toBe(-1);
    expect(topIndex([null, null])).toBe(-1);
  });
});

describe('logging one result', () => {
  it('saves the test and its options', async () => {
    const res = await call('POST', '/api/test-log', entry({ winner_traits: 'Number, number; urgency', notes: 'n' }));
    expect(res.status).toBe(201);
    const { tests } = await log();
    expect(tests).toHaveLength(1);
    expect(tests[0]).toMatchObject({
      content_id: 'vid1',
      video_title: 'Coastal road trip',
      source: 'youtube',
      status: 'conclusive',
      end_date: '2026-03-01',
      winner_traits: 'number, urgency',
      notes: 'n',
      winner_index: 1,
    });
    expect(tests[0].variants.map((v: any) => v.watch_time_share)).toEqual([40, 60]);
  });

  it('marks ties, missing scores and "performed same" as no winner, and dates a blank end date', async () => {
    for (const extra of [
      { result: 'same' },
      { variants: opts(['a', 50], ['b', 50]) },
      { variants: opts(['a'], ['b'], ['']) },
    ]) {
      expect((await call('POST', '/api/test-log', entry({ ...extra, end_date: '' }))).status).toBe(201);
    }
    const { tests } = await log();
    expect(tests.map((t: any) => [t.status, t.winner_index])).toEqual(Array(3).fill(['inconclusive', null]));
    expect(tests[0].end_date).toBe(new Date().toISOString().slice(0, 10));
  });

  it('finds the video by id, link or exact title', async () => {
    for (const video of ['https://youtu.be/vid1', 'https://www.youtube.com/watch?v=vid1', 'coastal ROAD trip']) {
      const res = await call('POST', '/api/test-log', entry({ video }));
      expect(((await res.json()) as any).video_id, video).toBe('vid1');
    }
  });

  it.each([
    [{ video: '' }, 'video is required'],
    [{ video: 'nope' }, 'no video matches'],
    [{ video: 'Twin title' }, 'more than one video'],
    [{ video: 'secret' }, 'no video matches'],
    [{ test_type: 'vibes' }, 'type must be'],
    [{ source: 'tiktok' }, 'source must be'],
    [{ end_date: '2026-02-30' }, 'real YYYY-MM-DD'],
    [{ variants: undefined }, 'at least 2'],
    [{ variants: opts(['only', 1]) }, 'at least 2'],
    [{ variants: opts(['a', 101], ['b', 1]) }, 'from 0 to 100'],
    [{ variants: opts(['a', 'lots'], ['b', 1]) }, 'from 0 to 100'],
    [{ variants: opts(['', 5], ['b', 1]) }, 'needs an option'],
    [{ variants: Array.from({ length: 11 }, (_, i) => ({ value: `${i}` })) }, 'at most 10'],
    [{ result: 'maybe' }, 'result must be'],
    [{ result: 'winner', variants: opts(['a'], ['b']) }, 'a winner needs'],
  ])('rejects %j', async (extra, message) => {
    const res = await call('POST', '/api/test-log', entry(extra));
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toContain(message);
    expect((await log()).tests).toEqual([]);
  });

  it('rejects a body that is not JSON', async () => {
    expect((await call('POST', '/api/test-log', 'nope')).status).toBe(400);
    expect((await call('POST', '/api/test-log/import', 'nope')).status).toBe(400);
  });
});

describe('bulk paste', () => {
  const rows = [
    'video,type,source,end date,result,traits,option 1,score 1,option 2,score 2',
    'vid1,title,,2026-03-01,,,"Slow, scenic drive",41,New title,59',
    'vid2,thumbnail,TubeBuddy,2026-03-02,,face; text,wide shot,3.1,close-up face,4.8',
  ].join('\n');

  it('previews without saving, then imports every row with its own options', async () => {
    const preview = await importText(rows, true);
    expect(preview.imported).toBe(0);
    expect(preview.rows.map((r: any) => r.line)).toEqual([2, 3]);
    expect((await log()).tests).toEqual([]);

    expect((await importText(rows)).imported).toBe(2);
    const { tests } = await log();
    expect(tests.map((t: any) => [t.content_id, t.source, t.variants.map((v: any) => v.value)])).toEqual([
      ['vid2', 'tubebuddy', ['wide shot', 'close-up face']],
      ['vid1', 'youtube', ['Slow, scenic drive', 'New title']],
    ]);
  });

  it('saves nothing if any row is bad', async () => {
    const result = await importText(`${rows}\nnope,title,,,,,a,1,b,2`);
    expect(result.imported).toBe(0);
    expect(result.rows[2]).toEqual({ line: 4, error: 'no video matches "nope"' });
    expect((await log()).tests).toEqual([]);
  });

  it('does not log the same result twice', async () => {
    const line = 'vid1,title,,,,,a,1,b,2';
    expect((await importText(`${line}\n${line}`)).rows[1].error).toBe('already logged');
    expect((await importText(line)).imported).toBe(1);
    expect((await importText(line)).rows[0].error).toBe('already logged');
  });

  it('rejects empty and oversized pastes', async () => {
    for (const text of ['', 'video,type', 'x\n'.repeat(MAX_IMPORT_ROWS + 1)]) {
      expect((await call('POST', '/api/test-log/import', { text })).status).toBe(400);
    }
  });
});

describe('roll-up', () => {
  it('counts winners, title patterns, reasons and sources', async () => {
    await call('POST', '/api/test-log', entry({ winner_traits: 'urgency' }));
    await call('POST', '/api/test-log', entry({ source: 'vidiq', variants: opts(['1 day', 70], ['one day', 30]) }));
    await call('POST', '/api/test-log', entry({ result: 'inconclusive', winner_traits: 'ignored' }));
    // A running test from the video page is listed but not counted.
    await call('POST', '/api/content/vid1/tests', { test_type: 'title', variants: [{ value: 'x' }, { value: 'y' }] });

    const { tests, summary } = await log();
    expect(tests).toHaveLength(4);
    expect(summary).toMatchObject({
      finished: 3,
      winners: 2,
      original_wins: 1,
      by_type: [{ name: 'title', tests: 3, winners: 2 }],
      winner_tags: [{ name: 'urgency', test_type: 'title', wins: 1 }],
    });
    expect(summary.by_source).toEqual([
      { name: 'youtube', tests: 2, winners: 1 },
      { name: 'vidiq', tests: 1, winners: 1 },
    ]);
    expect(summary.title_traits).toContainEqual({ name: 'Has a number', compared: 2, won: 2 });
    expect(summary.title_traits).toContainEqual({ name: 'Has a word in ALL CAPS', compared: 1, won: 1 });
  });
});

describe('tenant isolation', () => {
  it('neither shows, matches nor deletes another tenant’s tests', async () => {
    await call('POST', '/api/test-log', entry());
    const theirs = await log('other');
    expect(theirs.tests).toEqual([]);
    expect(theirs.summary.finished).toBe(0);

    expect((await call('POST', '/api/test-log', entry(), 'other')).status).toBe(400);
    expect((await importText('vid1,title,,,,,a,1,b,2', false, 'other')).imported).toBe(0);
    const [mine] = (await log()).tests;
    expect((await call('DELETE', `/api/tests/${mine.id}`, undefined, 'other')).status).toBe(404);
    expect((await log()).tests).toHaveLength(1);
  });

  it('stamps rows with their owner', async () => {
    expect((await call('POST', '/api/test-log', entry({ video: 'secret' }), 'other')).status).toBe(201);
    for (const table of ['tests', 'test_variants']) {
      const { results } = await env.DB.prepare(`SELECT user_id FROM ${table}`).all<{ user_id: string }>();
      expect(new Set(results.map((r) => r.user_id))).toEqual(new Set(['other']));
    }
    expect((await log()).tests).toEqual([]);
  });
});
