// Vlog Planner API (PLAN.md "Phase P"), mounted at /api/plans by index.ts so
// the tenant middleware there has already run. Makes no outbound calls.
import { Hono } from 'hono';
import type { Tenant } from './tenant';

export const PLAN_STATUSES = ['idea', 'planning', 'filming', 'editing', 'scheduled', 'live', 'archived'];

const DEFAULT_TEMPLATE_ID = 'default';

// Positions closer together than this get renumbered before another is
// squeezed between them.
const MIN_GAP = 1e-6;

// Every column except plan_json, which list queries must not load.
const COLUMNS = [
  'id', 'working_title', 'status', 'sequence_pos', 'location', 'region', 'one_line_idea', 'storyline_1',
  'storyline_2', 'audience_note', 'target_length_sec', 'target_post_date', 'actual_live_date',
  'disclosure_flag', 'youtube_video_id', 'plan_version', 'created_at', 'updated_at',
];
const SELECT_COLUMNS = COLUMNS.map((c) => `v.${c}`).join(', ');

const TEXT_FIELDS = ['location', 'region', 'one_line_idea', 'storyline_1', 'storyline_2', 'audience_note'];
const DATE_FIELDS = ['target_post_date', 'actual_live_date'];

// What a concept looks like in any response: never image_data, which only the
// image route in plan-parts.ts returns.
export const THUMBNAIL_COLUMNS = `id, video_id, overlay_text, has_faces, has_text_or_arrow, has_clear_subject,
  is_test_candidate, image_data IS NOT NULL AS has_image`;

export type PlanEnv = { Bindings: { DB: D1Database }; Variables: { tenant: Tenant } };
export type Body = Record<string, unknown>;
type Fields = Record<string, string | number | null>;

// Picks the user-editable columns out of a request body. Absent keys stay
// untouched; null (or an empty string) clears an optional field.
function readFields(body: Body): { fields: Fields } | { error: string } {
  const fields: Fields = {};
  const { working_title, status, target_length_sec, disclosure_flag } = body;

  if (working_title !== undefined) {
    if (typeof working_title !== 'string' || !working_title.trim()) return { error: 'working_title is required' };
    fields.working_title = working_title.trim();
  }
  if (status !== undefined) {
    if (typeof status !== 'string' || !PLAN_STATUSES.includes(status)) {
      return { error: `status must be one of: ${PLAN_STATUSES.join(', ')}` };
    }
    fields.status = status;
  }
  for (const key of TEXT_FIELDS) {
    const value = body[key];
    if (value === undefined) continue;
    if (value !== null && typeof value !== 'string') return { error: `${key} must be text` };
    fields[key] = value?.trim() || null;
  }
  for (const key of DATE_FIELDS) {
    const value = body[key];
    if (value === undefined) continue;
    if (value === null || value === '') fields[key] = null;
    else if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) fields[key] = value;
    else return { error: `${key} must be a YYYY-MM-DD date` };
  }
  if (target_length_sec !== undefined) {
    if (target_length_sec !== null && !(Number.isInteger(target_length_sec) && (target_length_sec as number) >= 0)) {
      return { error: 'target_length_sec must be a whole number of seconds' };
    }
    fields.target_length_sec = target_length_sec as number | null;
  }
  if (disclosure_flag !== undefined) {
    if (![true, false, 0, 1].includes(disclosure_flag as boolean | number)) {
      return { error: 'disclosure_flag must be true or false' };
    }
    fields.disclosure_flag = disclosure_flag ? 1 : 0;
  }
  return { fields };
}

const ID_PREFIXES: Record<string, string> = {
  hook_beats: 'hb',
  sections: 's',
  talking_points: 'tp',
  shots: 'sh',
  prepublish: 'pp',
};

// Copies a plan document (or a template) with a fresh id on every list item and
// every checkbox cleared. Ids are what the field sheet matches on, so two plans
// must never share them.
export function freshDocument(value: unknown, listName?: string): unknown {
  if (Array.isArray(value)) return value.map((item) => freshDocument(item, listName));
  if (value === null || typeof value !== 'object') return value;
  const copy: Body = {};
  if (listName) {
    const prefix = ID_PREFIXES[listName] ?? 'it';
    copy.id = `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  }
  for (const [key, child] of Object.entries(value)) {
    if (key === 'id') continue;
    if (key === 'checked') copy[key] = false;
    else if (key === 'checked_at') copy[key] = null;
    else copy[key] = freshDocument(child, Array.isArray(child) ? key : undefined);
  }
  return copy;
}

// The sequence_pos that puts plan `movingId` directly before or after the
// anchor plan, or null if the tenant has no such anchor.
async function positionNextTo(
  db: D1Database,
  userId: string,
  movingId: string,
  anchorId: string,
  side: 'before' | 'after'
): Promise<number | null> {
  const { results: others } = await db
    .prepare('SELECT id, sequence_pos FROM videos WHERE user_id = ? AND id != ? ORDER BY sequence_pos, id')
    .bind(userId, movingId)
    .all<{ id: string; sequence_pos: number }>();
  const anchor = others.findIndex((row) => row.id === anchorId);
  if (anchor === -1) return null;

  const insertAt = side === 'before' ? anchor : anchor + 1;
  const prev = others[insertAt - 1]?.sequence_pos;
  const next = others[insertAt]?.sequence_pos;
  if (prev === undefined) return next! - 1;
  if (next === undefined) return prev + 1;
  if (next - prev > MIN_GAP) return (prev + next) / 2;

  await db.batch(
    others.map((row, i) =>
      db.prepare('UPDATE videos SET sequence_pos = ? WHERE id = ? AND user_id = ?').bind(i + 1, row.id, userId)
    )
  );
  return insertAt + 0.5;
}

export function findPlan(db: D1Database, userId: string, id: string) {
  return db
    .prepare(`SELECT ${SELECT_COLUMNS} FROM videos v WHERE v.id = ? AND v.user_id = ?`)
    .bind(id, userId)
    .first();
}

export async function readPlan(db: D1Database, userId: string, id: string) {
  const row = await db
    .prepare(`SELECT ${SELECT_COLUMNS}, v.plan_json FROM videos v WHERE v.id = ? AND v.user_id = ?`)
    .bind(id, userId)
    .first<Body & { plan_json: string }>();
  if (!row) return null;
  const { plan_json, ...columns } = row;
  const children = async (sql: string) => (await db.prepare(sql).bind(id, userId).all()).results;
  return {
    ...columns,
    doc: JSON.parse(plan_json),
    titles: await children('SELECT * FROM plan_title_variants WHERE video_id = ? AND user_id = ? ORDER BY position, id'),
    keywords: await children('SELECT * FROM plan_keywords WHERE video_id = ? AND user_id = ? ORDER BY id'),
    // Metadata only: images are up to ~50 KB each.
    thumbnails: await children(
      `SELECT ${THUMBNAIL_COLUMNS} FROM plan_thumbnail_concepts WHERE video_id = ? AND user_id = ? ORDER BY id`
    ),
  };
}

export async function readBody(req: { json: () => Promise<unknown> }): Promise<Body | null> {
  const body = await req.json().catch(() => null);
  return body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Body) : null;
}

export const INVALID_BODY = { error: 'request body must be a JSON object' };

export const planner = new Hono<PlanEnv>();

// Without ?status= the archived plans are left out; ?status=all includes them.
planner.get('/', async (c) => {
  const { userId } = c.var.tenant;
  const status = c.req.query('status');
  const q = c.req.query('q')?.trim();
  if (status && status !== 'all' && !PLAN_STATUSES.includes(status)) {
    return c.json({ error: `status must be one of: all, ${PLAN_STATUSES.join(', ')}` }, 400);
  }

  const keywords = `(SELECT group_concat(k.keyword, char(10)) FROM plan_keywords k
                       WHERE k.video_id = v.id AND k.user_id = v.user_id)`;
  const where = ['v.user_id = ?'];
  const params: string[] = [userId];
  if (!status) {
    where.push("v.status != 'archived'");
  } else if (status !== 'all') {
    where.push('v.status = ?');
    params.push(status);
  }
  if (q) {
    const searched = ['v.working_title', 'v.location', 'v.region', 'v.one_line_idea', 'v.status', keywords];
    where.push(`(${searched.map((col) => `instr(lower(COALESCE(${col}, '')), lower(?)) > 0`).join(' OR ')})`);
    params.push(...searched.map(() => q));
  }

  const { results } = await c.env.DB.prepare(
    `SELECT ${SELECT_COLUMNS}, ${keywords} AS keywords FROM videos v
     WHERE ${where.join(' AND ')} ORDER BY v.sequence_pos, v.id`
  )
    .bind(...params)
    .all();
  return c.json(results);
});

// New plans and ideas go to the end of the sequence.
planner.post('/', async (c) => {
  const { userId } = c.var.tenant;
  const body = await readBody(c.req);
  if (!body) return c.json(INVALID_BODY, 400);
  const parsed = readFields({ ...body, working_title: body.working_title ?? '' });
  if ('error' in parsed) return c.json(parsed, 400);

  const templateId = typeof body.template_id === 'string' ? body.template_id : DEFAULT_TEMPLATE_ID;
  const template = await c.env.DB.prepare(
    'SELECT structure_json FROM plan_templates WHERE id = ? AND (user_id IS NULL OR user_id = ?)'
  )
    .bind(templateId, userId)
    .first<{ structure_json: string }>();
  if (!template) return c.json({ error: 'template not found' }, 404);

  const id = crypto.randomUUID();
  const fields: Fields = {
    ...parsed.fields,
    id,
    user_id: userId,
    plan_json: JSON.stringify(freshDocument(JSON.parse(template.structure_json))),
  };
  const columns = Object.keys(fields);
  await c.env.DB.prepare(
    `INSERT INTO videos (${columns.join(', ')}, sequence_pos)
     VALUES (${columns.map(() => '?').join(', ')},
             (SELECT COALESCE(MAX(sequence_pos), 0) + 1 FROM videos WHERE user_id = ?))`
  )
    .bind(...Object.values(fields), userId)
    .run();
  return c.json(await readPlan(c.env.DB, userId, id), 201);
});

planner.get('/:id', async (c) => {
  const plan = await readPlan(c.env.DB, c.var.tenant.userId, c.req.param('id'));
  return plan ? c.json(plan) : c.json({ error: 'not found' }, 404);
});

// Columns only. The plan document has its own versioned endpoint (plan-doc.ts).
planner.put('/:id', async (c) => {
  const { userId } = c.var.tenant;
  const id = c.req.param('id');
  const body = await readBody(c.req);
  if (!body) return c.json(INVALID_BODY, 400);
  const parsed = readFields(body);
  if ('error' in parsed) return c.json(parsed, 400);
  // Keys come from readFields' fixed list, never straight from the request.
  const columns = Object.keys(parsed.fields);
  if (columns.length === 0) return c.json({ error: 'nothing to update' }, 400);

  const { meta } = await c.env.DB.prepare(
    `UPDATE videos SET ${columns.map((col) => `${col} = ?`).join(', ')}, updated_at = CURRENT_TIMESTAMP
     WHERE id = ? AND user_id = ?`
  )
    .bind(...Object.values(parsed.fields), id, userId)
    .run();
  if (meta.changes === 0) return c.json({ error: 'not found' }, 404);
  return c.json(await findPlan(c.env.DB, userId, id));
});

planner.delete('/:id', async (c) => {
  const { meta } = await c.env.DB.prepare('DELETE FROM videos WHERE id = ? AND user_id = ?')
    .bind(c.req.param('id'), c.var.tenant.userId)
    .run();
  if (meta.changes === 0) return c.json({ error: 'not found' }, 404);
  return c.body(null, 204);
});

// Body: { before_id } or { after_id }, naming the plan to sit next to.
planner.post('/:id/move', async (c) => {
  const { userId } = c.var.tenant;
  const id = c.req.param('id');
  const body = await readBody(c.req);
  if (!body) return c.json(INVALID_BODY, 400);
  const { before_id, after_id } = body;
  const anchorId = before_id ?? after_id;
  if (typeof anchorId !== 'string' || (before_id != null && after_id != null) || anchorId === id) {
    return c.json({ error: 'give exactly one of before_id or after_id, naming another plan' }, 400);
  }
  if (!(await findPlan(c.env.DB, userId, id))) return c.json({ error: 'not found' }, 404);

  const position = await positionNextTo(c.env.DB, userId, id, anchorId, before_id != null ? 'before' : 'after');
  if (position === null) return c.json({ error: 'not found' }, 404);
  await c.env.DB.prepare(
    'UPDATE videos SET sequence_pos = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?'
  )
    .bind(position, id, userId)
    .run();
  return c.json(await findPlan(c.env.DB, userId, id));
});

// A duplicate is a new, unpublished plan placed right after its source: no
// YouTube link, dates or test winners, and every checkbox cleared.
planner.post('/:id/duplicate', async (c) => {
  const { userId } = c.var.tenant;
  const db = c.env.DB;
  const sourceId = c.req.param('id');
  const source = await db
    .prepare('SELECT status, plan_json FROM videos WHERE id = ? AND user_id = ?')
    .bind(sourceId, userId)
    .first<{ status: string; plan_json: string }>();
  if (!source) return c.json({ error: 'not found' }, 404);

  const id = crypto.randomUUID();
  const position = await positionNextTo(db, userId, id, sourceId, 'after');
  const status = source.status === 'idea' ? 'idea' : 'planning';
  const doc = JSON.stringify(freshDocument(JSON.parse(source.plan_json)));
  // Child rows are copied inside D1, so images never pass through the Worker.
  const copy = (table: string, columns: string) =>
    db
      .prepare(
        `INSERT INTO ${table} (user_id, video_id, ${columns})
         SELECT user_id, ?, ${columns} FROM ${table} WHERE video_id = ? AND user_id = ? ORDER BY id`
      )
      .bind(id, sourceId, userId);

  await db.batch([
    db
      .prepare(
        `INSERT INTO videos (id, user_id, working_title, status, sequence_pos, location, region, one_line_idea,
                             storyline_1, storyline_2, audience_note, target_length_sec, disclosure_flag, plan_json)
         SELECT ?, user_id, working_title || ' (copy)', ?, ?, location, region, one_line_idea,
                storyline_1, storyline_2, audience_note, target_length_sec, disclosure_flag, ?
         FROM videos WHERE id = ? AND user_id = ?`
      )
      .bind(id, status, position, doc, sourceId, userId),
    copy('plan_title_variants', 'text, position, is_test_candidate'),
    copy('plan_keywords', 'keyword, score, volume, competition, notes, is_anchor'),
    copy(
      'plan_thumbnail_concepts',
      'image_data, overlay_text, has_faces, has_text_or_arrow, has_clear_subject, is_test_candidate'
    ),
  ]);
  return c.json(await readPlan(db, userId, id), 201);
});
