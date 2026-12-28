import { env, fetchMock } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import worker, { app } from './index';
import { applySchema } from './test-schema';
import { fetchRecentUploads, syncYouTubeUploads } from './youtube';

const TENANT = { userId: 'dalton', uploadsPlaylistId: 'UUxxxx' };
const OTHER = { userId: 'other', uploadsPlaylistId: 'UUyyyy' };

// Lets a test attach title/thumbnail data to the shared, persistent
// mockVideoStatuses handler for specific video IDs — this is how tests
// simulate reclassifyExisting (the videos.list?part=snippet,status pass over
// every stored video) noticing a change on a video that ISN'T part of the
// mocked playlistItems ("recent uploads") response.
const videoSnippetOverrides = new Map<string, { title?: string; thumbnailUrl?: string }>();

// Lets a test control the image bytes the persistent mockThumbnailImages
// handler serves for a video ID (null = respond 404). Videos without an
// entry get `img-<id>`, so by default every thumbnail is stable across syncs.
const thumbnailImageOverrides = new Map<string, string | null>();

function imageBody(videoId: string): string {
  return thumbnailImageOverrides.has(videoId) ? (thumbnailImageOverrides.get(videoId) ?? '') : `img-${videoId}`;
}

function dataUrlFor(body: string): string {
  return `data:image/jpeg;base64,${btoa(body)}`;
}

async function sha256Hex(body: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

// Stores a known thumbnail for a video, as if a previous sync had already
// recorded it as the baseline.
async function seedThumbnail(videoId: string, body: string) {
  await env.DB.prepare(
    `INSERT INTO video_thumbnails (video_id, image_hash, snapshot, updated_at) VALUES (?, ?, ?, '2026-01-01T00:00:00Z')`
  )
    .bind(videoId, await sha256Hex(body), dataUrlFor(body))
    .run();
}

beforeAll(async () => {
  await applySchema(env.DB);
  fetchMock.activate();
  fetchMock.disableNetConnect();
  // Persistent mocks for the /shorts/ redirect check and the videos.list status
  // lookup that fetchRecentUploads/reclassifyExisting always make alongside
  // playlistItems. They're generic (any video id, any batch), so registering
  // them once here covers every test below.
  mockShortsRedirect();
  mockVideoStatuses('private');
  mockThumbnailImages();
});

beforeEach(async () => {
  await env.DB.exec('DELETE FROM content_changelog');
  await env.DB.exec('DELETE FROM video_thumbnails');
  await env.DB.exec('DELETE FROM youtube_videos');
  videoSnippetOverrides.clear();
  thumbnailImageOverrides.clear();
});

function mockPlaylistItems(
  videos: Array<{ videoId: string; title: string; publishedAt: string; thumbnailUrl?: string }>
) {
  fetchMock
    .get('https://www.googleapis.com')
    .intercept({ path: /\/youtube\/v3\/playlistItems/ })
    .reply(200, {
      items: videos.map((v) => ({
        snippet: {
          title: v.title,
          publishedAt: v.publishedAt,
          resourceId: { videoId: v.videoId },
          ...(v.thumbnailUrl ? { thumbnails: { high: { url: v.thumbnailUrl } } } : {}),
        },
      })),
    });
}

function mockPlaylistItemsError(status: number) {
  fetchMock
    .get('https://www.googleapis.com')
    .intercept({ path: /\/youtube\/v3\/playlistItems/ })
    .reply(status, { error: 'mocked failure' });
}

// undici's mock reply never performs a real HTTP redirect, so res.url stays
// on the requested /shorts/<id> URL — every test video therefore resolves
// as video_type 'short'. None of the assertions below check video_type, so
// this is just satisfying resolveVideoUrl's fetch, not modeling real
// YouTube redirect behavior.
function mockShortsRedirect() {
  fetchMock
    .get('https://www.youtube.com')
    .intercept({ path: /\/shorts\// })
    .reply(200, '')
    .persist();
}

function mockThumbnailImages() {
  fetchMock
    .get('https://i.ytimg.com')
    .intercept({ path: /\/vi\// })
    .reply((opts) => {
      const videoId = opts.path.split('/')[2];
      if (thumbnailImageOverrides.get(videoId) === null) return { statusCode: 404, data: '' };
      return {
        statusCode: 200,
        data: imageBody(videoId),
        responseOptions: { headers: { 'content-type': 'image/jpeg' } },
      };
    })
    .persist();
}

function mockVideoStatuses(privacyStatus: string) {
  fetchMock
    .get('https://www.googleapis.com')
    .intercept({ path: /\/youtube\/v3\/videos/ })
    .reply(200, (opts) => {
      const query = opts.path.split('?')[1] || '';
      const ids = (new URLSearchParams(query).get('id') || '').split(',').filter(Boolean);
      return {
        items: ids.map((id) => {
          const override = videoSnippetOverrides.get(id);
          return {
            id,
            status: { privacyStatus },
            ...(override
              ? {
                  snippet: {
                    title: override.title,
                    ...(override.thumbnailUrl ? { thumbnails: { high: { url: override.thumbnailUrl } } } : {}),
                  },
                }
              : {}),
          };
        }),
      };
    })
    .persist();
}

describe('fetchRecentUploads', () => {
  it('parses videos from the API response', async () => {
    mockPlaylistItems([
      { videoId: 'abc123', title: 'Video One', publishedAt: '2026-01-01T00:00:00Z' },
    ]);
    const videos = await fetchRecentUploads('fake-key', 'UUxxxx');
    expect(videos).toEqual([
      {
        videoId: 'abc123',
        title: 'Video One',
        publishedAt: '2026-01-01T00:00:00Z',
        // mockShortsRedirect() never performs a real redirect, so every test
        // video resolves as a short — see its comment above.
        sourceUrl: 'https://www.youtube.com/shorts/abc123',
        videoType: 'short',
        status: 'draft',
      },
    ]);
  });

  it('throws on a non-200 response', async () => {
    mockPlaylistItemsError(403);
    await expect(fetchRecentUploads('fake-key', 'UUxxxx')).rejects.toThrow();
  });
});

describe('syncYouTubeUploads', () => {
  it('inserts new videos as draft content', async () => {
    mockPlaylistItems([
      { videoId: 'v1', title: 'First', publishedAt: '2026-01-01T00:00:00Z' },
      { videoId: 'v2', title: 'Second', publishedAt: '2026-01-02T00:00:00Z' },
      { videoId: 'v3', title: 'Third', publishedAt: '2026-01-03T00:00:00Z' },
    ]);

    const result = await syncYouTubeUploads(env.DB, 'fake-key', TENANT);
    expect(result.inserted).toBe(3);
    expect(result.skipped).toBe(0);

    const { results } = await env.DB.prepare('SELECT * FROM youtube_videos').all();
    expect(results).toHaveLength(3);
    expect(results.every((r: any) => r.status === 'draft')).toBe(true);
    expect(results.map((r: any) => r.video_id).sort()).toEqual(['v1', 'v2', 'v3']);
  });

  it('does not duplicate videos already stored by video_id', async () => {
    await env.DB.prepare(
      `INSERT INTO youtube_videos (video_id, title, source_url, status) VALUES (?, ?, ?, 'draft')`
    )
      .bind('v1', 'Existing', 'https://www.youtube.com/watch?v=v1')
      .run();

    mockPlaylistItems([
      { videoId: 'v1', title: 'First', publishedAt: '2026-01-01T00:00:00Z' },
      { videoId: 'v2', title: 'Second', publishedAt: '2026-01-02T00:00:00Z' },
      { videoId: 'v3', title: 'Third', publishedAt: '2026-01-03T00:00:00Z' },
    ]);

    const result = await syncYouTubeUploads(env.DB, 'fake-key', TENANT);
    expect(result.inserted).toBe(2);
    expect(result.skipped).toBe(1);

    const { results } = await env.DB.prepare('SELECT * FROM youtube_videos').all();
    expect(results).toHaveLength(3);
  });

  it('logs a changelog entry and updates the stored title when it changes', async () => {
    await env.DB.prepare(
      `INSERT INTO youtube_videos (video_id, title, source_url, status, thumbnail_url) VALUES (?, ?, ?, 'draft', ?)`
    )
      .bind('v1', 'Old Title', 'https://www.youtube.com/watch?v=v1', 'https://img.example/old.jpg')
      .run();

    mockPlaylistItems([
      {
        videoId: 'v1',
        title: 'New Title',
        publishedAt: '2026-01-01T00:00:00Z',
        thumbnailUrl: 'https://img.example/old.jpg',
      },
    ]);

    const result = await syncYouTubeUploads(env.DB, 'fake-key', TENANT);
    expect(result.skipped).toBe(1);
    expect(result.changelogged).toBe(1);

    const row = await env.DB.prepare('SELECT title FROM youtube_videos WHERE video_id = ?').bind('v1').first();
    expect(row).toEqual({ title: 'New Title' });

    const { results } = await env.DB.prepare('SELECT * FROM content_changelog').all();
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      video_id: 'v1',
      change_type: 'title',
      old_value: 'Old Title',
      new_value: 'New Title',
    });
  });

  it('updates a changed thumbnail_url without logging it as a thumbnail change', async () => {
    // YouTube keeps the same URL when a thumbnail is replaced, and a URL can
    // move (e.g. high -> maxres) without the image changing, so only the
    // image bytes count as a change.
    await env.DB.prepare(
      `INSERT INTO youtube_videos (video_id, title, source_url, status, thumbnail_url) VALUES (?, ?, ?, 'draft', ?)`
    )
      .bind('v1', 'Same Title', 'https://www.youtube.com/watch?v=v1', 'https://img.example/old.jpg')
      .run();
    await seedThumbnail('v1', 'img-v1');
    videoSnippetOverrides.set('v1', { title: 'Same Title', thumbnailUrl: 'https://img.example/new.jpg' });
    mockPlaylistItems([]);

    const result = await syncYouTubeUploads(env.DB, 'fake-key', TENANT);
    expect(result.changelogged).toBe(0);

    const row = await env.DB.prepare('SELECT thumbnail_url FROM youtube_videos WHERE video_id = ?')
      .bind('v1')
      .first();
    expect(row).toEqual({ thumbnail_url: 'https://img.example/new.jpg' });
  });

  it('logs a thumbnail change with before/after snapshots when the image bytes change', async () => {
    await env.DB.prepare(
      `INSERT INTO youtube_videos (video_id, title, source_url, status, thumbnail_url) VALUES (?, ?, ?, 'live', ?)`
    )
      .bind('v1', 'Same Title', 'https://www.youtube.com/watch?v=v1', 'https://img.example/same.jpg')
      .run();
    await seedThumbnail('v1', 'old-image');
    thumbnailImageOverrides.set('v1', 'new-image');
    mockPlaylistItems([]);

    const result = await syncYouTubeUploads(env.DB, 'fake-key', TENANT);
    expect(result.changelogged).toBe(1);

    const { results } = await env.DB.prepare('SELECT * FROM content_changelog').all();
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      video_id: 'v1',
      change_type: 'thumbnail',
      old_value: dataUrlFor('old-image'),
      new_value: dataUrlFor('new-image'),
    });

    const stored = await env.DB.prepare('SELECT image_hash, snapshot FROM video_thumbnails WHERE video_id = ?')
      .bind('v1')
      .first();
    expect(stored).toEqual({ image_hash: await sha256Hex('new-image'), snapshot: dataUrlFor('new-image') });
  });

  it('records a baseline thumbnail the first time it sees a video, without logging a change', async () => {
    mockPlaylistItems([{ videoId: 'v1', title: 'First', publishedAt: '2026-01-01T00:00:00Z' }]);

    const result = await syncYouTubeUploads(env.DB, 'fake-key', TENANT);
    expect(result.changelogged).toBe(0);

    const stored = await env.DB.prepare('SELECT image_hash, snapshot FROM video_thumbnails WHERE video_id = ?')
      .bind('v1')
      .first();
    expect(stored).toEqual({ image_hash: await sha256Hex('img-v1'), snapshot: dataUrlFor('img-v1') });
  });

  it('skips the thumbnail check without failing the sync when the image fetch fails', async () => {
    await env.DB.prepare(
      `INSERT INTO youtube_videos (video_id, title, source_url, status) VALUES (?, ?, ?, 'live')`
    )
      .bind('v1', 'Same Title', 'https://www.youtube.com/watch?v=v1')
      .run();
    await seedThumbnail('v1', 'old-image');
    thumbnailImageOverrides.set('v1', null);
    mockPlaylistItems([]);

    const result = await syncYouTubeUploads(env.DB, 'fake-key', TENANT);
    expect(result.changelogged).toBe(0);

    const stored = await env.DB.prepare('SELECT image_hash FROM video_thumbnails WHERE video_id = ?')
      .bind('v1')
      .first();
    expect(stored).toEqual({ image_hash: await sha256Hex('old-image') });
  });

  it('writes no changelog rows when title and thumbnail are unchanged', async () => {
    await env.DB.prepare(
      `INSERT INTO youtube_videos (video_id, title, source_url, status, thumbnail_url) VALUES (?, ?, ?, 'draft', ?)`
    )
      .bind('v1', 'Same Title', 'https://www.youtube.com/watch?v=v1', 'https://img.example/same.jpg')
      .run();
    await seedThumbnail('v1', 'img-v1');

    mockPlaylistItems([
      {
        videoId: 'v1',
        title: 'Same Title',
        publishedAt: '2026-01-01T00:00:00Z',
        thumbnailUrl: 'https://img.example/same.jpg',
      },
    ]);

    const result = await syncYouTubeUploads(env.DB, 'fake-key', TENANT);
    expect(result.changelogged).toBe(0);

    const { results } = await env.DB.prepare('SELECT * FROM content_changelog').all();
    expect(results).toHaveLength(0);
  });

  it('writes two changelog rows when both title and thumbnail change in the same sync', async () => {
    await env.DB.prepare(
      `INSERT INTO youtube_videos (video_id, title, source_url, status, thumbnail_url) VALUES (?, ?, ?, 'draft', ?)`
    )
      .bind('v1', 'Old Title', 'https://www.youtube.com/watch?v=v1', 'https://img.example/old.jpg')
      .run();
    await seedThumbnail('v1', 'old-image');
    thumbnailImageOverrides.set('v1', 'new-image');

    mockPlaylistItems([
      {
        videoId: 'v1',
        title: 'New Title',
        publishedAt: '2026-01-01T00:00:00Z',
        thumbnailUrl: 'https://img.example/old.jpg',
      },
    ]);

    const result = await syncYouTubeUploads(env.DB, 'fake-key', TENANT);
    expect(result.changelogged).toBe(2);

    const { results } = await env.DB.prepare('SELECT change_type FROM content_changelog ORDER BY change_type').all();
    expect(results).toEqual([{ change_type: 'thumbnail' }, { change_type: 'title' }]);
  });

  it('stores thumbnail_url on insert for new videos', async () => {
    mockPlaylistItems([
      {
        videoId: 'v1',
        title: 'First',
        publishedAt: '2026-01-01T00:00:00Z',
        thumbnailUrl: 'https://img.example/first.jpg',
      },
    ]);

    await syncYouTubeUploads(env.DB, 'fake-key', TENANT);

    const row = await env.DB.prepare('SELECT thumbnail_url FROM youtube_videos WHERE video_id = ?')
      .bind('v1')
      .first();
    expect(row).toEqual({ thumbnail_url: 'https://img.example/first.jpg' });
  });

  it('catches a title/thumbnail change on a video outside the recent-uploads window', async () => {
    // v-old is NOT in the mocked playlistItems response below, simulating a
    // video that scrolled out of the "recent uploads" playlist. Only the
    // reclassifyExisting pass (which checks every stored video, not just
    // recently-fetched ones) can catch its title/thumbnail change.
    await env.DB.prepare(
      `INSERT INTO youtube_videos (video_id, title, source_url, status, thumbnail_url) VALUES (?, ?, ?, 'live', ?)`
    )
      .bind('v-old', 'Old Title From Months Ago', 'https://www.youtube.com/watch?v=v-old', 'https://img.example/old.jpg')
      .run();
    await seedThumbnail('v-old', 'old-image');

    videoSnippetOverrides.set('v-old', {
      title: 'Retitled Old Video',
      thumbnailUrl: 'https://img.example/retitled.jpg',
    });
    thumbnailImageOverrides.set('v-old', 'retitled-image');

    mockPlaylistItems([{ videoId: 'v-new', title: 'Unrelated Recent Upload', publishedAt: '2026-01-05T00:00:00Z' }]);

    const result = await syncYouTubeUploads(env.DB, 'fake-key', TENANT);
    // Both changes on v-old (title + thumbnail), found via reclassifyExisting.
    expect(result.changelogged).toBe(2);

    const row = await env.DB.prepare('SELECT title, thumbnail_url FROM youtube_videos WHERE video_id = ?')
      .bind('v-old')
      .first();
    expect(row).toEqual({ title: 'Retitled Old Video', thumbnail_url: 'https://img.example/retitled.jpg' });

    const { results } = await env.DB.prepare(
      'SELECT change_type, old_value, new_value FROM content_changelog WHERE video_id = ? ORDER BY change_type'
    )
      .bind('v-old')
      .all();
    expect(results).toEqual([
      { change_type: 'thumbnail', old_value: dataUrlFor('old-image'), new_value: dataUrlFor('retitled-image') },
      { change_type: 'title', old_value: 'Old Title From Months Ago', new_value: 'Retitled Old Video' },
    ]);
  });

  it('does not log a changelog entry for a stored video the API returns no snippet for', async () => {
    // No override set for v-old, mirroring mockVideoStatuses's default
    // response shape (status only, no snippet) — reclassifyExisting must not
    // treat "no data returned" as "changed to undefined/empty".
    await env.DB.prepare(
      `INSERT INTO youtube_videos (video_id, title, source_url, status, thumbnail_url) VALUES (?, ?, ?, 'live', ?)`
    )
      .bind('v-old', 'Untouched Title', 'https://www.youtube.com/watch?v=v-old', 'https://img.example/untouched.jpg')
      .run();

    mockPlaylistItems([]);

    const result = await syncYouTubeUploads(env.DB, 'fake-key', TENANT);
    expect(result.changelogged).toBe(0);

    const row = await env.DB.prepare('SELECT title, thumbnail_url FROM youtube_videos WHERE video_id = ?')
      .bind('v-old')
      .first();
    expect(row).toEqual({ title: 'Untouched Title', thumbnail_url: 'https://img.example/untouched.jpg' });
  });

  it('POST /api/sync/youtube returns 502 on API failure', async () => {
    mockPlaylistItemsError(500);
    const res = await app.request('/api/sync/youtube', { method: 'POST' }, env);
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBeTruthy();
  });
});

describe('syncYouTubeUploads tenant isolation', () => {
  async function insertVideo(userId: string, videoId: string, title: string) {
    await env.DB.prepare(
      `INSERT INTO youtube_videos (user_id, video_id, title, source_url, status) VALUES (?, ?, ?, ?, 'live')`
    )
      .bind(userId, videoId, title, `https://www.youtube.com/watch?v=${videoId}`)
      .run();
  }

  const all = async (sql: string) => (await env.DB.prepare(sql).all()).results;

  it("never touches another tenant's videos, and stamps what it writes", async () => {
    await insertVideo('dalton', 'theirs', 'Original');
    await insertVideo('other', 'own', 'Before');
    await seedThumbnail('theirs', 'their-old-image');
    thumbnailImageOverrides.set('theirs', 'their-new-image');
    videoSnippetOverrides.set('theirs', { title: 'Changed upstream' });
    videoSnippetOverrides.set('own', { title: 'After' });

    const theirRows = () =>
      Promise.all([
        all(`SELECT * FROM youtube_videos WHERE video_id = 'theirs'`),
        all(`SELECT * FROM video_thumbnails WHERE video_id = 'theirs'`),
        all(`SELECT * FROM content_changelog WHERE video_id = 'theirs'`),
      ]);
    const before = await theirRows();

    // The other tenant's playlist also lists a video dalton already has.
    mockPlaylistItems([
      { videoId: 'theirs', title: 'Changed upstream', publishedAt: '2026-01-01T00:00:00Z' },
      { videoId: 'new', title: 'Brand New', publishedAt: '2026-02-01T00:00:00Z' },
    ]);
    const result = await syncYouTubeUploads(env.DB, 'fake-key', OTHER);

    expect(result.inserted).toBe(1);
    expect(result.skipped).toBe(1);
    expect(await theirRows()).toEqual(before);
    expect(await all(`SELECT video_id FROM youtube_videos WHERE user_id = 'other' ORDER BY video_id`)).toEqual([
      { video_id: 'new' },
      { video_id: 'own' },
    ]);
    expect(await all(`SELECT user_id, video_id FROM content_changelog`)).toEqual([
      { user_id: 'other', video_id: 'own' },
    ]);
    expect(await all(`SELECT user_id, video_id FROM video_thumbnails WHERE video_id != 'theirs' ORDER BY video_id`)).toEqual([
      { user_id: 'other', video_id: 'new' },
      { user_id: 'other', video_id: 'own' },
    ]);
  });

  it('runs the scheduled sync for the configured tenant', async () => {
    mockPlaylistItems([{ videoId: 'cron1', title: 'From Cron', publishedAt: '2026-01-01T00:00:00Z' }]);

    await worker.scheduled({} as ScheduledEvent, env as never, {} as ExecutionContext);

    expect(await all(`SELECT user_id, video_id FROM youtube_videos`)).toEqual([{ user_id: 'dalton', video_id: 'cron1' }]);
  });
});
