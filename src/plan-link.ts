// Linking a plan to its published video, and promoting candidates to a test
// (PLAN.md "Phase P"), mounted at /api/plans. D1 only, no outbound calls.
import { Hono } from 'hono';
import { findPlan, readBody, INVALID_BODY, type PlanEnv } from './planner';

interface LinkedVideo {
  video_id: string;
  title: string;
  status: string;
  publish_date: string | null;
}

const VIDEO_COLUMNS = 'video_id, title, status, publish_date, source_url, thumbnail_url, video_type';

// Title tests compare titles against each other; a thumbnail test can track one.
const MIN_CANDIDATES = { title: 2, thumbnail: 1 };

// A video that isn't public yet makes the plan scheduled, with no live date.
// publish_date is a UTC timestamp, so the date taken from it is the UTC one.
function linkedState(video: LinkedVideo) {
  const live = video.status === 'live';
  return { status: live ? 'live' : 'scheduled', liveDate: live ? (video.publish_date?.slice(0, 10) ?? null) : null };
}

// Writes the link, unless the plan has meanwhile been linked to something else.
// Target dates are never touched, and a live date is only replaced by another.
async function writeLink(db: D1Database, userId: string, planId: string, video: LinkedVideo) {
  const { status, liveDate } = linkedState(video);
  const { meta } = await db
    .prepare(
      `UPDATE videos SET youtube_video_id = ?, status = ?, actual_live_date = COALESCE(?, actual_live_date),
         updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND user_id = ? AND (youtube_video_id IS NULL OR youtube_video_id = ?)`
    )
    .bind(video.video_id, status, liveDate, planId, userId, video.video_id)
    .run();
  return meta.changes > 0;
}

const normaliseTitle = (title: string) => title.trim().toLocaleLowerCase();

// The sync hook: links a newly synced video to an unlinked plan in scheduled or
// editing whose working title matches, ignoring case. Compared here rather than
// in SQL because SQLite's lower() only handles ASCII. It never creates a plan,
// and never throws: a failed link must not fail the sync.
export async function autoLinkPlan(
  db: D1Database,
  userId: string,
  video: { videoId: string; title: string; status: string; publishedAt: string }
): Promise<void> {
  try {
    const { results } = await db
      .prepare(
        `SELECT id, working_title FROM videos
         WHERE user_id = ? AND youtube_video_id IS NULL AND status IN ('scheduled', 'editing')
         ORDER BY status = 'scheduled' DESC, sequence_pos, id`
      )
      .bind(userId)
      .all<{ id: string; working_title: string }>();
    const wanted = normaliseTitle(video.title);
    const plan = results.find((p) => normaliseTitle(p.working_title) === wanted);
    if (!plan) return;
    await writeLink(db, userId, plan.id, {
      video_id: video.videoId,
      title: video.title,
      status: video.status,
      publish_date: video.publishedAt,
    });
  } catch (err) {
    console.error(`could not link a plan to ${video.videoId}`, err);
  }
}

const findVideo = (db: D1Database, userId: string, videoId: string) =>
  db
    .prepare(`SELECT ${VIDEO_COLUMNS} FROM youtube_videos WHERE video_id = ? AND user_id = ?`)
    .bind(videoId, userId)
    .first<LinkedVideo>();

const daysBetween = (from: string | null, to: string | null) =>
  from && to ? Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) : null;

export const planLink = new Hono<PlanEnv>();

// Everything the Publish tab shows: the linked video and its tests, or the
// videos that could be linked (title matches first).
planLink.get('/:id/link', async (c) => {
  const { userId } = c.var.tenant;
  const db = c.env.DB;
  const plan = await findPlan(db, userId, c.req.param('id'));
  if (!plan) return c.json({ error: 'not found' }, 404);
  const videoId = plan.youtube_video_id as string | null;
  const video = videoId ? await findVideo(db, userId, videoId) : null;

  let videos: LinkedVideo[] = [];
  let tests: unknown[] = [];
  if (video) {
    tests = (
      await db
        .prepare(
          `SELECT t.id, t.test_type, t.status, t.start_date, t.end_date,
             (SELECT COUNT(*) FROM test_variants tv WHERE tv.test_id = t.id AND tv.user_id = t.user_id) AS variants
           FROM tests t WHERE t.content_id = ? AND t.user_id = ? ORDER BY t.created_at, t.id`
        )
        .bind(video.video_id, userId)
        .all()
    ).results;
  } else {
    videos = (
      await db
        .prepare(
          `SELECT ${VIDEO_COLUMNS} FROM youtube_videos y WHERE y.user_id = ?
             AND NOT EXISTS (SELECT 1 FROM videos v WHERE v.youtube_video_id = y.video_id AND v.user_id = y.user_id)
           ORDER BY y.publish_date DESC NULLS LAST, y.video_id`
        )
        .bind(userId)
        .all<LinkedVideo>()
    ).results;
  }
  const wanted = normaliseTitle(plan.working_title as string);
  const matches = (v: LinkedVideo) => normaliseTitle(v.title) === wanted;

  return c.json({
    video,
    videos: videos
      .map((v) => ({ ...v, title_matches: matches(v) }))
      .sort((a, b) => Number(b.title_matches) - Number(a.title_matches)),
    tests,
    // Positive is late, negative is early.
    days_from_target: daysBetween(plan.target_post_date as string | null, plan.actual_live_date as string | null),
  });
});

// Body: { video_id }. Linking the same video again refreshes the status and
// live date, which is how a scheduled plan is marked live once it is public.
planLink.post('/:id/link', async (c) => {
  const { userId } = c.var.tenant;
  const db = c.env.DB;
  const id = c.req.param('id');
  const body = await readBody(c.req);
  if (!body) return c.json(INVALID_BODY, 400);
  const { video_id } = body;
  if (typeof video_id !== 'string' || !video_id) return c.json({ error: 'video_id is required' }, 400);

  const plan = await findPlan(db, userId, id);
  if (!plan) return c.json({ error: 'not found' }, 404);
  const video = await findVideo(db, userId, video_id);
  if (!video) return c.json({ error: 'video not found' }, 404);
  if (plan.youtube_video_id && plan.youtube_video_id !== video_id) {
    return c.json({ error: 'this plan is already linked to another video; unlink it first' }, 409);
  }
  const taken = await db
    .prepare('SELECT 1 FROM videos WHERE youtube_video_id = ? AND user_id = ? AND id != ?')
    .bind(video_id, userId, id)
    .first();
  if (taken) return c.json({ error: 'that video is already linked to another plan' }, 409);

  if (!(await writeLink(db, userId, id, video))) {
    return c.json({ error: 'the plan changed while linking; try again' }, 409);
  }
  return c.json(await findPlan(db, userId, id));
});

// The live date came from the video, so it goes too. A live plan goes back to
// editing; the video and any tests on it are left alone.
planLink.delete('/:id/link', async (c) => {
  const { userId } = c.var.tenant;
  const id = c.req.param('id');
  const { meta } = await c.env.DB.prepare(
    `UPDATE videos SET youtube_video_id = NULL, actual_live_date = NULL,
       status = CASE status WHEN 'live' THEN 'editing' ELSE status END, updated_at = CURRENT_TIMESTAMP
     WHERE id = ? AND user_id = ? AND youtube_video_id IS NOT NULL`
  )
    .bind(id, userId)
    .run();
  if (meta.changes === 0) return c.json({ error: 'not found' }, 404);
  return c.json(await findPlan(c.env.DB, userId, id));
});

// Body: { test_type: 'title' | 'thumbnail', start_date? }. Creates one test on
// the linked video from the flagged candidates.
planLink.post('/:id/promote-test', async (c) => {
  const { userId } = c.var.tenant;
  const db = c.env.DB;
  const id = c.req.param('id');
  const body = await readBody(c.req);
  if (!body) return c.json(INVALID_BODY, 400);
  const { test_type, start_date = null } = body;
  if (test_type !== 'title' && test_type !== 'thumbnail') {
    return c.json({ error: 'test_type must be title or thumbnail' }, 400);
  }
  if (start_date !== null && !(typeof start_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(start_date))) {
    return c.json({ error: 'start_date must be a YYYY-MM-DD date' }, 400);
  }
  const plan = await findPlan(db, userId, id);
  if (!plan) return c.json({ error: 'not found' }, 404);
  const videoId = plan.youtube_video_id as string | null;
  if (!videoId) return c.json({ error: 'link the plan to its video first' }, 409);

  const candidates =
    test_type === 'title'
      ? `SELECT text AS value FROM plan_title_variants
         WHERE video_id = ? AND user_id = ? AND is_test_candidate = 1 ORDER BY position, id`
      : `SELECT image_data AS value FROM plan_thumbnail_concepts
         WHERE video_id = ? AND user_id = ? AND is_test_candidate = 1 AND image_data IS NOT NULL ORDER BY id`;
  const values = (await db.prepare(candidates).bind(id, userId).all<{ value: string }>()).results.map((r) => r.value);
  const min = MIN_CANDIDATES[test_type];
  if (values.length < min) {
    const what = test_type === 'title' ? 'titles' : 'thumbnail concepts with an image';
    return c.json({ error: `flag at least ${min} ${what} as test candidates` }, 400);
  }

  // Pressing the button twice must not record the same test twice.
  const { results: existing } = await db
    .prepare(
      `SELECT tv.test_id, tv.value FROM test_variants tv JOIN tests t ON t.id = tv.test_id
       WHERE t.content_id = ? AND t.user_id = ? AND tv.user_id = t.user_id AND t.test_type = ?`
    )
    .bind(videoId, userId, test_type)
    .all<{ test_id: number; value: string }>();
  const key = (list: string[]) => JSON.stringify([...list].sort());
  const sameTest = [...new Set(existing.map((r) => r.test_id))].some(
    (testId) => key(existing.filter((r) => r.test_id === testId).map((r) => r.value)) === key(values)
  );
  if (sameTest) return c.json({ error: 'that test is already on the video' }, 409);

  // One batch is one transaction, so the newest test of this type is this one.
  const addVariant = db.prepare(
    `INSERT INTO test_variants (user_id, test_id, value)
     SELECT ?, MAX(id), ? FROM tests WHERE user_id = ? AND content_id = ? AND test_type = ?`
  );
  const [inserted] = await db.batch([
    db
      .prepare('INSERT INTO tests (user_id, content_id, test_type, start_date, notes) VALUES (?, ?, ?, ?, ?)')
      .bind(userId, videoId, test_type, start_date, `From the plan "${plan.working_title}"`),
    ...values.map((value) => addVariant.bind(userId, value, userId, videoId, test_type)),
  ]);
  return c.json({ id: inserted.meta.last_row_id, test_type, content_id: videoId, variants: values.length }, 201);
});
