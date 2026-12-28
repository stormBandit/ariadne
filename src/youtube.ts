import { upstreamFetch } from './connectivity';
import { autoLinkPlan } from './plan-link';
import type { Tenant } from './tenant';

export interface YouTubeVideo {
  videoId: string;
  title: string;
  publishedAt: string;
  sourceUrl: string;
  videoType: 'video' | 'short';
  status: 'live' | 'draft';
  thumbnailUrl?: string;
}

export class YouTubeApiError extends Error {}

// Workers Free allows 50 external subrequests per invocation, redirect hops
// included (D1 queries count against a separate 1,000 limit). One sync spends
// up to 12 on recent uploads (1 playlistItems + 10 /shorts/ checks + 1
// videos.list), then 1 videos.list + 2 per video below: 45 in total. Every
// stored video is still checked, a batch at a time, oldest-checked first.
export const RECLASSIFY_BATCH_SIZE = 16;

interface PlaylistItemsResponse {
  items?: Array<{
    snippet?: {
      title?: string;
      publishedAt?: string;
      resourceId?: { videoId?: string };
      thumbnails?: {
        maxres?: { url?: string };
        high?: { url?: string };
      };
    };
  }>;
}

interface VideosListResponse {
  items?: Array<{
    id?: string;
    status?: { privacyStatus?: string };
    snippet?: {
      title?: string;
      thumbnails?: {
        maxres?: { url?: string };
        high?: { url?: string };
      };
    };
  }>;
}

interface VideoDetails {
  status: 'live' | 'draft';
  title?: string;
  thumbnailUrl?: string;
}

// Resolves whether a video ID is a Short from the /shorts/ redirect. YouTube
// redirects /shorts/ID to /watch?v=ID for regular videos, and keeps it on
// /shorts/ID for Shorts. The redirect is read rather than followed, because a
// followed hop would cost a second subrequest.
export async function resolveVideoUrl(videoId: string): Promise<{ sourceUrl: string; videoType: 'video' | 'short' }> {
  const res = await upstreamFetch(`https://www.youtube.com/shorts/${videoId}`, { redirect: 'manual' });
  const location = res.headers.get('location');
  const isShort = !location || location.includes('/shorts/');
  return {
    sourceUrl: isShort ? `https://www.youtube.com/shorts/${videoId}` : `https://www.youtube.com/watch?v=${videoId}`,
    videoType: isShort ? 'short' : 'video',
  };
}

// Fetches status, title, and thumbnail for a batch of video IDs (max 50 per
// call). Requesting `part=snippet,status` in one call (rather than two
// separate calls) is what lets reclassifyExisting check every stored video
// for title/thumbnail changes at no extra request cost beyond the status
// check it already did. Maps privacyStatus: 'public' -> 'live', else 'draft'.
async function fetchVideoDetails(apiKey: string, videoIds: string[]): Promise<Map<string, VideoDetails>> {
  const details = new Map<string, VideoDetails>();
  for (let i = 0; i < videoIds.length; i += 50) {
    const batch = videoIds.slice(i, i + 50);
    const url = new URL('https://www.googleapis.com/youtube/v3/videos');
    url.searchParams.set('part', 'snippet,status');
    url.searchParams.set('id', batch.join(','));
    url.searchParams.set('key', apiKey);

    const res = await upstreamFetch(url.toString());
    if (!res.ok) {
      const errorBody = await res.text().catch(() => '');
      throw new YouTubeApiError(`YouTube API request failed: ${res.status} ${errorBody}`.trim());
    }

    const body = (await res.json()) as VideosListResponse;
    for (const item of body.items ?? []) {
      if (!item.id) continue;
      details.set(item.id, {
        status: item.status?.privacyStatus === 'public' ? 'live' : 'draft',
        title: item.snippet?.title,
        thumbnailUrl: item.snippet?.thumbnails?.maxres?.url ?? item.snippet?.thumbnails?.high?.url,
      });
    }
  }
  return details;
}

export async function fetchRecentUploads(
  apiKey: string,
  uploadsPlaylistId: string,
  maxResults = 10
): Promise<YouTubeVideo[]> {
  const url = new URL('https://www.googleapis.com/youtube/v3/playlistItems');
  url.searchParams.set('part', 'snippet');
  url.searchParams.set('playlistId', uploadsPlaylistId);
  url.searchParams.set('maxResults', String(maxResults));
  url.searchParams.set('key', apiKey);

  const res = await upstreamFetch(url.toString());
  if (!res.ok) {
    const errorBody = await res.text().catch(() => '');
    console.error('YouTube API error response:', res.status, errorBody);
    throw new YouTubeApiError(`YouTube API request failed: ${res.status} ${errorBody}`.trim());
  }

  const body = (await res.json()) as PlaylistItemsResponse;
  if (!Array.isArray(body.items)) {
    throw new YouTubeApiError('YouTube API response missing items array');
  }

  const rawVideos: Array<{ videoId: string; title: string; publishedAt: string; thumbnailUrl?: string }> = [];
  for (const item of body.items) {
    const videoId = item.snippet?.resourceId?.videoId;
    const title = item.snippet?.title;
    const publishedAt = item.snippet?.publishedAt;
    if (!videoId || !title || !publishedAt) continue;
    const thumbnailUrl = item.snippet?.thumbnails?.maxres?.url ?? item.snippet?.thumbnails?.high?.url;
    rawVideos.push({ videoId, title, publishedAt, thumbnailUrl });
  }

  const [resolvedUrls, videoDetails] = await Promise.all([
    Promise.all(rawVideos.map(async (v) => ({ videoId: v.videoId, ...(await resolveVideoUrl(v.videoId)) }))),
    fetchVideoDetails(apiKey, rawVideos.map((v) => v.videoId)),
  ]);

  const urlMap = new Map(resolvedUrls.map((r) => [r.videoId, r]));

  return rawVideos.map((v) => ({
    ...v,
    sourceUrl: urlMap.get(v.videoId)?.sourceUrl ?? `https://www.youtube.com/watch?v=${v.videoId}`,
    videoType: urlMap.get(v.videoId)?.videoType ?? 'video',
    status: videoDetails.get(v.videoId)?.status ?? 'live',
  }));
}

export interface SyncResult {
  fetched: number;
  inserted: number;
  skipped: number;
  reclassified: number;
  changelogged: number;
  insertedTitles: string[];
  // Stored videos this run re-checked for changes, out of the tenant's total.
  checked: number;
  totalVideos: number;
}

type ContentChange =
  | { type: 'title'; oldValue: string; newValue: string }
  // oldValue/newValue are thumbnail snapshots (data URLs) — see fetchThumbnailSnapshot.
  | { type: 'thumbnail'; oldValue: string; newValue: string; hash: string };

interface ThumbnailSnapshot {
  hash: string;
  // Encoded only when the image needs storing: most checks find no change, and
  // Workers Free allows just 10ms of CPU per invocation.
  toDataUrl: () => string;
}

// YouTube serves a replaced thumbnail at the exact same URL
// (i.ytimg.com/vi/<id>/...), so a thumbnail_url comparison can never see a
// thumbnail change. Instead we fetch the small mqdefault image (320x180,
// ~20KB), hash its bytes, and compare against the stored hash in
// video_thumbnails. The image itself is kept as a data URL because the old
// version is gone from YouTube's CDN the moment it's replaced — without a
// snapshot the Change History tab couldn't show what it changed from.
// Returns null on any fetch failure, so one missing image never fails a sync.
async function fetchThumbnailSnapshot(videoId: string): Promise<ThumbnailSnapshot | null> {
  try {
    const res = await fetch(`https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`);
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const hash = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
    const contentType = res.headers.get('content-type') || 'image/jpeg';
    const toDataUrl = () => {
      let binary = '';
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      return `data:${contentType};base64,${btoa(binary)}`;
    };
    return { hash, toDataUrl };
  } catch {
    return null;
  }
}

function upsertThumbnailStatement(db: D1Database, userId: string, videoId: string, snapshot: { hash: string; dataUrl: string }) {
  return db
    .prepare(
      `INSERT INTO video_thumbnails (user_id, video_id, image_hash, snapshot, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (video_id) DO UPDATE SET image_hash = excluded.image_hash, snapshot = excluded.snapshot,
         updated_at = excluded.updated_at`
    )
    .bind(userId, videoId, snapshot.hash, snapshot.dataUrl, new Date().toISOString());
}

// Applies a video's detected title/thumbnail changes and writes their
// content_changelog rows in a single D1 batch, so the stored value and its
// log entry can never drift out of sync.
async function applyContentChanges(
  db: D1Database,
  userId: string,
  videoId: string,
  changes: ContentChange[]
): Promise<void> {
  if (changes.length === 0) return;
  const changedAt = new Date().toISOString();
  const statements = changes.flatMap((change) => [
    change.type === 'title'
      ? db
          .prepare('UPDATE youtube_videos SET title = ? WHERE video_id = ? AND user_id = ?')
          .bind(change.newValue, videoId, userId)
      : upsertThumbnailStatement(db, userId, videoId, { hash: change.hash, dataUrl: change.newValue }),
    db
      .prepare(
        `INSERT INTO content_changelog (user_id, video_id, changed_at, change_type, old_value, new_value)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .bind(userId, videoId, changedAt, change.type, change.oldValue, change.newValue),
  ]);
  await db.batch(statements);
}

// Reclassifies the tenant's stored videos (not just the ones fetchRecentUploads
// just returned) by re-running the redirect check and re-fetching status, title,
// and thumbnail, updating any fields that have changed. This is what catches a
// title/thumbnail edit on an old video that's long since fallen out of the
// "recent uploads" window fetchRecentUploads looks at.
//
// Each run takes one batch: never-checked videos first, then the ones checked
// longest ago, so successive runs rotate through the whole library.
async function reclassifyExisting(
  db: D1Database,
  apiKey: string,
  userId: string
): Promise<{ reclassified: number; changelogged: number; checked: number; totalVideos: number }> {
  const total = await db
    .prepare('SELECT COUNT(*) AS n FROM youtube_videos WHERE user_id = ?')
    .bind(userId)
    .first<{ n: number }>();

  const { results } = await db
    .prepare(
      `SELECT v.video_id, v.title, v.thumbnail_url, t.image_hash, t.snapshot
       FROM youtube_videos v
       LEFT JOIN video_thumbnails t ON t.video_id = v.video_id AND t.user_id = v.user_id
       LEFT JOIN video_sync_checks c ON c.video_id = v.video_id AND c.user_id = v.user_id
       WHERE v.user_id = ?
       ORDER BY c.checked_at, v.publish_date DESC, v.video_id
       LIMIT ?`
    )
    .bind(userId, RECLASSIFY_BATCH_SIZE)
    .all<{
      video_id: string;
      title: string;
      thumbnail_url: string | null;
      image_hash: string | null;
      snapshot: string | null;
    }>();

  const videoIds = results.map((r) => r.video_id);

  const [resolvedUrls, videoDetails, thumbnails] = await Promise.all([
    Promise.all(videoIds.map(async (id) => ({ videoId: id, ...(await resolveVideoUrl(id)) }))),
    fetchVideoDetails(apiKey, videoIds),
    Promise.all(videoIds.map(async (id) => [id, await fetchThumbnailSnapshot(id)] as const)),
  ]);

  const urlMap = new Map(resolvedUrls.map((r) => [r.videoId, r]));
  const thumbnailMap = new Map(thumbnails);

  let reclassified = 0;
  let changelogged = 0;
  for (const row of results) {
    const resolved = urlMap.get(row.video_id);
    const details = videoDetails.get(row.video_id);
    const status = details?.status ?? 'live';

    if (resolved) {
      const { meta } = await db
        .prepare(
          'UPDATE youtube_videos SET source_url = ?, video_type = ?, status = ? WHERE video_id = ? AND user_id = ? AND (source_url != ? OR video_type != ? OR status != ?)'
        )
        .bind(resolved.sourceUrl, resolved.videoType, status, row.video_id, userId, resolved.sourceUrl, resolved.videoType, status)
        .run();
      if (meta.changes > 0) reclassified++;
    }

    // The URL itself isn't a change signal (see fetchThumbnailSnapshot), but
    // it can still move (e.g. high -> maxres once YouTube generates it), so
    // keep it current without logging anything.
    if (details?.thumbnailUrl && details.thumbnailUrl !== row.thumbnail_url) {
      await db
        .prepare('UPDATE youtube_videos SET thumbnail_url = ? WHERE video_id = ? AND user_id = ?')
        .bind(details.thumbnailUrl, row.video_id, userId)
        .run();
    }

    const changes: ContentChange[] = [];
    if (details?.title && details.title !== row.title) {
      changes.push({ type: 'title', oldValue: row.title, newValue: details.title });
    }
    const snapshot = thumbnailMap.get(row.video_id);
    if (snapshot && row.image_hash && row.snapshot && snapshot.hash !== row.image_hash) {
      changes.push({ type: 'thumbnail', oldValue: row.snapshot, newValue: snapshot.toDataUrl(), hash: snapshot.hash });
    }
    if (changes.length > 0) {
      await applyContentChanges(db, userId, row.video_id, changes);
      changelogged += changes.length;
    }
    // First time we've seen this video's thumbnail: record a baseline to diff
    // future syncs against. Nothing to log — there's no "before" yet.
    if (snapshot && !row.image_hash) {
      const baseline = { hash: snapshot.hash, dataUrl: snapshot.toDataUrl() };
      await upsertThumbnailStatement(db, userId, row.video_id, baseline).run();
    }

    // Stamped even if the image fetch failed, so one broken video can't hold
    // its place at the front of the queue. It is retried on the next pass.
    await db
      .prepare(
        `INSERT INTO video_sync_checks (user_id, video_id, checked_at) VALUES (?, ?, ?)
         ON CONFLICT (video_id) DO UPDATE SET checked_at = excluded.checked_at`
      )
      .bind(userId, row.video_id, new Date().toISOString())
      .run();
  }

  return { reclassified, changelogged, checked: results.length, totalVideos: total?.n ?? 0 };
}

export async function syncYouTubeUploads(
  db: D1Database,
  apiKey: string,
  { userId, uploadsPlaylistId }: Tenant
): Promise<SyncResult> {
  const videos = await fetchRecentUploads(apiKey, uploadsPlaylistId);

  const result: SyncResult = {
    fetched: videos.length,
    inserted: 0,
    skipped: 0,
    reclassified: 0,
    changelogged: 0,
    insertedTitles: [],
    checked: 0,
    totalVideos: 0,
  };

  for (const video of videos) {
    const existing = await db
      // Deliberately not filtered by user_id: video_id is the primary key, so
      // we need to know if anyone already has it before inserting.
      .prepare('SELECT user_id, title FROM youtube_videos WHERE video_id = ?')
      .bind(video.videoId)
      .first<{ user_id: string; title: string }>();

    if (existing) {
      result.skipped++;
      if (existing.user_id !== userId) continue;

      // Thumbnail changes are detected by reclassifyExisting below, which
      // reaches every stored video (this one included) over successive runs.
      const changes: ContentChange[] = [];
      if (video.title !== existing.title) {
        changes.push({ type: 'title', oldValue: existing.title, newValue: video.title });
      }
      if (changes.length > 0) {
        await applyContentChanges(db, userId, video.videoId, changes);
        result.changelogged += changes.length;
      }
      continue;
    }

    await db
      .prepare(
        `INSERT INTO youtube_videos
           (user_id, video_id, title, source_url, publish_date, status, video_type, thumbnail_url)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        userId,
        video.videoId,
        video.title,
        video.sourceUrl,
        video.publishedAt,
        video.status,
        video.videoType,
        video.thumbnailUrl ?? null
      )
      .run();

    await autoLinkPlan(db, userId, video); // D1 only, never throws
    result.inserted++;
    result.insertedTitles.push(video.title);
  }

  const reclassifyResult = await reclassifyExisting(db, apiKey, userId);
  result.reclassified = reclassifyResult.reclassified;
  result.changelogged += reclassifyResult.changelogged;
  result.checked = reclassifyResult.checked;
  result.totalVideos = reclassifyResult.totalVideos;

  return result;
}
