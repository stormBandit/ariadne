import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { levelFor } from './ctr-health';
import { app } from './index';
import sampleData from '../scripts/c3-sample-data.sql?raw';
import sampleCleanup from '../scripts/c3-sample-data-cleanup.sql?raw';
import { applySchema } from './test-schema';

beforeAll(async () => {
  await applySchema(env.DB);
});

beforeEach(async () => {
  for (const table of ['ctr_dismissed', 'analytics_snapshots', 'reach_daily', 'youtube_videos']) {
    await env.DB.exec(`DELETE FROM ${table}`);
  }
});

function call(method: string, path: string, tenant?: string) {
  return app.request(path, { method }, tenant ? { ...env, TENANT_ID: tenant } : env);
}

async function report(query = '', tenant?: string) {
  const res = await call('GET', `/api/ctr-health${query}`, tenant);
  expect(res.status).toBe(200);
  return (await res.json()) as any;
}

const ids = (data: any) => data.rows.map((r: any) => r.video_id);

async function video(id: string, type = 'video', userId = 'dalton') {
  await env.DB.prepare('INSERT INTO youtube_videos (user_id, video_id, title, video_type) VALUES (?, ?, ?, ?)')
    .bind(userId, id, `Video ${id}`, type)
    .run();
}

async function reach(id: string, date: string, impressions: number, ctr: number, userId = 'dalton') {
  await env.DB.prepare('INSERT INTO reach_daily (user_id, date, video_id, impressions, clicks) VALUES (?, ?, ?, ?, ?)')
    .bind(userId, date, id, impressions, impressions * ctr)
    .run();
}

// Channel average: (10000*.02 + 10000*.045 + 20000*.055) / 40000 = 4.375%.
async function threeVideos() {
  await video('bad');
  await video('near');
  await video('good', 'short');
  await reach('bad', '2026-03-01', 10000, 0.02);
  await reach('near', '2026-03-01', 10000, 0.042);
  await reach('good', '2026-03-01', 20000, 0.0565);
}

describe('levels', () => {
  it('splits at the average and at 80% of it', () => {
    expect(levelFor(0.05, 0.05)).toBe('at_or_above');
    expect(levelFor(0.06, 0.05)).toBe('at_or_above');
    expect(levelFor(0.049, 0.05)).toBe('slightly_below');
    expect(levelFor(0.04, 0.05)).toBe('slightly_below');
    expect(levelFor(0.039, 0.05)).toBe('well_below');
  });
});

describe('GET /api/ctr-health', () => {
  it('is empty without impression data, not zero', async () => {
    await video('a');
    expect(await report()).toMatchObject({ rows: [], channel_avg_ctr: null, latest_date: null, from: null });
  });

  it('ranks by missed clicks against the channel average', async () => {
    await threeVideos();
    const data = await report();
    const average = (200 + 420 + 1130) / 40000;
    expect(data.channel_avg_ctr).toBeCloseTo(average, 10);
    expect(ids(data)).toEqual(['bad', 'near', 'good']);
    expect(data.rows[0].missed_clicks).toBeCloseTo(10000 * (average - 0.02), 6);
    expect(data.rows[2].missed_clicks).toBeLessThan(0);
    expect(data.rows.map((r: any) => r.level)).toEqual(['well_below', 'slightly_below', 'at_or_above']);
    expect(data.rows[0]).toMatchObject({ title: 'Video bad', dismissed: false, snapshot: null, impressions: 10000 });
  });

  it('keeps the baseline when filtering by type or impressions', async () => {
    await threeVideos();
    const all = await report();
    const shorts = await report('?type=short');
    expect(ids(shorts)).toEqual(['good']);
    expect(shorts.channel_avg_ctr).toBe(all.channel_avg_ctr);
    expect(ids(await report('?type=video'))).toEqual(['bad', 'near']);

    const big = await report('?min=15000');
    expect(ids(big)).toEqual(['good']);
    expect(big).toMatchObject({ below_threshold: 2, channel_avg_ctr: all.channel_avg_ctr, min_impressions: 15000 });
  });

  it('defaults to at least 1000 impressions, and counts videos with no data', async () => {
    await video('small');
    await video('none');
    await video('zero');
    await reach('small', '2026-03-01', 999, 0.05);
    await reach('zero', '2026-03-01', 0, 0);
    expect(await report()).toMatchObject({ rows: [], below_threshold: 1, no_data: 2 });
    expect(ids(await report('?min=0'))).toEqual(['small']);
  });

  it('filters by date, counting back from the newest day with data', async () => {
    await video('a');
    await reach('a', '2026-01-01', 1000, 0.1);
    await reach('a', '2026-03-01', 2000, 0.05);
    await reach('a', '2026-03-31', 3000, 0.02);

    expect(await report()).toMatchObject({ from: '2026-03-04', to: '2026-03-31', data_days: 1 });
    expect((await report('?days=31')).rows[0].impressions).toBe(5000);
    expect(await report('?days=all')).toMatchObject({ from: '2026-01-01', data_days: 3 });
    expect((await report('?from=2026-02-01&to=2026-03-01')).rows[0]).toMatchObject({ impressions: 2000, ctr: 0.05 });
    expect((await report('?from=2026-03-01')).rows[0].impressions).toBe(5000);
    expect((await report('?to=2026-03-01')).rows[0].impressions).toBe(3000);
    expect(await report('?from=2025-01-01&to=2025-02-01')).toMatchObject({ rows: [], channel_avg_ctr: null });
  });

  it('shows the latest snapshot, keeping missing numbers as null', async () => {
    await threeVideos();
    for (const [end, views] of [
      ['2026-02-01', 1],
      ['2026-03-01', null],
    ]) {
      await env.DB.prepare(
        `INSERT INTO analytics_snapshots (user_id, video_id, snapshotted_at, period_start, period_end, views,
           avg_view_duration_seconds) VALUES ('dalton', 'bad', 'x', '2026-01-01', ?, ?, 90)`
      )
        .bind(end, views)
        .run();
    }
    const data = await report();
    expect(ids(data)).toHaveLength(3);
    expect(data.rows[0].snapshot).toMatchObject({ period_end: '2026-03-01', views: null, avg_view_duration_seconds: 90 });
  });

  it('rejects bad filters', async () => {
    for (const query of [
      'type=live',
      'min=-1',
      'min=abc',
      'min=1.5',
      'from=2026-02-30',
      'to=yesterday',
      'from=2026-03-02&to=2026-03-01',
      'days=0',
      'days=x',
    ]) {
      const res = await call('GET', `/api/ctr-health?${query}`);
      expect(res.status, query).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBeTruthy();
    }
  });
});

describe('dismissing', () => {
  it('can be set, repeated and undone', async () => {
    await threeVideos();
    for (let i = 0; i < 2; i++) expect((await call('PUT', '/api/ctr-health/dismissed/bad')).status).toBe(200);
    expect((await report()).rows.map((r: any) => r.dismissed)).toEqual([true, false, false]);
    for (let i = 0; i < 2; i++) expect((await call('DELETE', '/api/ctr-health/dismissed/bad')).status).toBe(200);
    expect((await report()).rows[0].dismissed).toBe(false);
  });

  it('404s an unknown video', async () => {
    expect((await call('PUT', '/api/ctr-health/dismissed/nope')).status).toBe(404);
  });
});

describe('tenant isolation', () => {
  it('uses only your own videos, impressions and dismissals', async () => {
    await video('mine');
    await video('theirs', 'video', 'other');
    await reach('mine', '2026-03-01', 1000, 0.05);
    await reach('theirs', '2026-03-05', 5000, 0.5, 'other');
    // Another tenant's row for your video id must not count.
    await reach('mine', '2026-03-02', 9000, 0.9, 'other');

    const data = await report();
    expect(ids(data)).toEqual(['mine']);
    expect(data).toMatchObject({ latest_date: '2026-03-01', channel_avg_ctr: 0.05 });
    expect(data.rows[0].impressions).toBe(1000);

    expect((await call('PUT', '/api/ctr-health/dismissed/mine', 'other')).status).toBe(404);
    expect(ids(await report('', 'other'))).toEqual(['theirs']);
  });
});

describe('sample data scripts', () => {
  const run = async (sql: string) => {
    for (const statement of sql.replace(/--.*$/gm, '').split(';')) {
      if (statement.trim()) await env.DB.prepare(statement).run();
    }
  };

  it('load every colour level, can be re-run, and are removed completely', async () => {
    await video('real');
    await reach('real', '2026-03-01', 1000, 0.05);
    await run(sampleData);
    await run(sampleData);

    const data = await report();
    expect(new Set(data.rows.map((r: any) => r.level))).toEqual(
      new Set(['well_below', 'slightly_below', 'at_or_above'])
    );
    expect(data.below_threshold).toBeGreaterThan(0);
    expect(data.no_data).toBeGreaterThan(0);
    await call('PUT', `/api/ctr-health/dismissed/${data.rows[0].video_id}`);

    await run(sampleCleanup);
    for (const table of ['youtube_videos', 'reach_daily', 'analytics_snapshots', 'ctr_dismissed']) {
      const { results } = await env.DB.prepare(`SELECT video_id FROM ${table}`).all<{ video_id: string }>();
      expect(results.map((r) => r.video_id).filter((id) => id !== 'real'), table).toEqual([]);
    }
    expect(ids(await report())).toEqual(['real']);
  });
});
