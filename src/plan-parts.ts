// The relational parts of a plan: title variants, keyword rows and thumbnail
// concepts. Mounted at /api/plans. GET /api/plans/:id returns all three.
import { Hono, type Context } from 'hono';
import { findPlan, readBody, INVALID_BODY, THUMBNAIL_COLUMNS, type Body, type PlanEnv } from './planner';

// Length of the whole data URL, so a concept image is about 50 KB at most.
export const MAX_IMAGE_CHARS = 50 * 1024;
const IMAGE_URL = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/;

type Value = string | number | null;
// Returns the value to store, or undefined if the input isn't allowed.
type Parser = (input: unknown) => Value | undefined;

const requiredText =
  (max: number): Parser =>
  (v) =>
    typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : undefined;
const optionalText =
  (max: number): Parser =>
  (v) => {
    if (v === null) return null;
    return typeof v === 'string' && v.length <= max ? v.trim() || null : undefined;
  };
const flag: Parser = (v) => ([true, false, 0, 1].includes(v as number) ? (v ? 1 : 0) : undefined);
const position: Parser = (v) => (Number.isInteger(v) ? (v as number) : undefined);
const score: Parser = (v) =>
  v === null || (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 100) ? (v as number | null) : undefined;
const image: Parser = (v) => {
  if (v === null) return null;
  if (typeof v !== 'string' || v.length > MAX_IMAGE_CHARS) return undefined;
  const match = IMAGE_URL.exec(v);
  return match && match[2].length % 4 === 0 ? v : undefined;
};

interface Part {
  path: string;
  table: string;
  columns: string; // what a response returns
  fields: Record<string, Parser>;
  required?: string; // must be given when creating
  exclusive?: string; // a flag only one row per plan may have
}

const PARTS: Part[] = [
  {
    path: 'titles',
    table: 'plan_title_variants',
    columns: '*',
    fields: { text: requiredText(500), position, is_test_candidate: flag, is_winner: flag },
    required: 'text',
  },
  {
    path: 'keywords',
    table: 'plan_keywords',
    columns: '*',
    fields: {
      keyword: requiredText(200),
      score,
      volume: optionalText(100),
      competition: optionalText(100),
      notes: optionalText(2000),
      is_anchor: flag,
    },
    required: 'keyword',
    exclusive: 'is_anchor',
  },
  {
    path: 'thumbnails',
    table: 'plan_thumbnail_concepts',
    columns: THUMBNAIL_COLUMNS,
    fields: {
      image_data: image,
      overlay_text: optionalText(500),
      has_faces: flag,
      has_text_or_arrow: flag,
      has_clear_subject: flag,
      is_test_candidate: flag,
    },
  },
];

// Picks the part's fields out of a request body. Keys come from the fixed list,
// never straight from the request.
function readFields(part: Part, body: Body): { fields: Record<string, Value> } | { error: string } {
  const fields: Record<string, Value> = {};
  for (const [name, parse] of Object.entries(part.fields)) {
    if (body[name] === undefined) continue;
    const value = parse(body[name]);
    if (value === undefined) return { error: `${name} is not valid` };
    fields[name] = value;
  }
  return { fields };
}

const readRow = (db: D1Database, part: Part, userId: string, planId: string, partId: unknown) =>
  db
    .prepare(`SELECT ${part.columns} FROM ${part.table} WHERE id = ? AND video_id = ? AND user_id = ?`)
    .bind(partId, planId, userId)
    .first();

// Clears the exclusive flag on every other row of the plan.
async function takeFlag(db: D1Database, part: Part, userId: string, planId: string, partId: unknown) {
  await db
    .prepare(`UPDATE ${part.table} SET ${part.exclusive} = 0 WHERE video_id = ? AND user_id = ? AND id != ?`)
    .bind(planId, userId, partId)
    .run();
}

async function createPart(c: Context<PlanEnv>, part: Part) {
  const { userId } = c.var.tenant;
  const planId = c.req.param('id')!;
  const body = await readBody(c.req);
  if (!body) return c.json(INVALID_BODY, 400);
  const parsed = readFields(part, body);
  if ('error' in parsed) return c.json(parsed, 400);
  if (part.required && parsed.fields[part.required] === undefined) {
    return c.json({ error: `${part.required} is required` }, 400);
  }
  if (!(await findPlan(c.env.DB, userId, planId))) return c.json({ error: 'not found' }, 404);

  const fields: Record<string, Value> = { ...parsed.fields, user_id: userId, video_id: planId };
  // A title without a position goes last.
  if (part.fields.position && fields.position === undefined) {
    fields.position = await c.env.DB.prepare(
      `SELECT COALESCE(MAX(position), 0) + 1 AS next FROM ${part.table} WHERE video_id = ? AND user_id = ?`
    )
      .bind(planId, userId)
      .first<number>('next');
  }
  const columns = Object.keys(fields);
  const { meta } = await c.env.DB.prepare(
    `INSERT INTO ${part.table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`
  )
    .bind(...Object.values(fields))
    .run();
  if (part.exclusive && fields[part.exclusive]) await takeFlag(c.env.DB, part, userId, planId, meta.last_row_id);
  return c.json(await readRow(c.env.DB, part, userId, planId, meta.last_row_id), 201);
}

async function updatePart(c: Context<PlanEnv>, part: Part) {
  const { userId } = c.var.tenant;
  const planId = c.req.param('id')!;
  const partId = c.req.param('partId')!;
  const body = await readBody(c.req);
  if (!body) return c.json(INVALID_BODY, 400);
  const parsed = readFields(part, body);
  if ('error' in parsed) return c.json(parsed, 400);
  const columns = Object.keys(parsed.fields);
  if (columns.length === 0) return c.json({ error: 'nothing to update' }, 400);

  const { meta } = await c.env.DB.prepare(
    `UPDATE ${part.table} SET ${columns.map((col) => `${col} = ?`).join(', ')}
     WHERE id = ? AND video_id = ? AND user_id = ?`
  )
    .bind(...Object.values(parsed.fields), partId, planId, userId)
    .run();
  if (meta.changes === 0) return c.json({ error: 'not found' }, 404);
  if (part.exclusive && parsed.fields[part.exclusive]) await takeFlag(c.env.DB, part, userId, planId, partId);
  return c.json(await readRow(c.env.DB, part, userId, planId, partId));
}

async function deletePart(c: Context<PlanEnv>, part: Part) {
  const { meta } = await c.env.DB.prepare(`DELETE FROM ${part.table} WHERE id = ? AND video_id = ? AND user_id = ?`)
    .bind(c.req.param('partId'), c.req.param('id'), c.var.tenant.userId)
    .run();
  if (meta.changes === 0) return c.json({ error: 'not found' }, 404);
  return c.body(null, 204);
}

export const planParts = new Hono<PlanEnv>();

for (const part of PARTS) {
  planParts.post(`/:id/${part.path}`, (c) => createPart(c, part));
  planParts.put(`/:id/${part.path}/:partId`, (c) => updatePart(c, part));
  planParts.delete(`/:id/${part.path}/:partId`, (c) => deletePart(c, part));
}

// The image itself, so it can be used directly as an <img> source.
planParts.get('/:id/thumbnails/:partId/image', async (c) => {
  const row = await c.env.DB.prepare(
    'SELECT image_data FROM plan_thumbnail_concepts WHERE id = ? AND video_id = ? AND user_id = ?'
  )
    .bind(c.req.param('partId'), c.req.param('id'), c.var.tenant.userId)
    .first<{ image_data: string | null }>();
  const match = IMAGE_URL.exec(row?.image_data ?? '');
  if (!match) return c.json({ error: 'not found' }, 404);
  const bytes = Uint8Array.from(atob(match[2]), (ch) => ch.charCodeAt(0));
  return c.body(bytes, 200, {
    'Content-Type': match[1],
    'Cache-Control': 'private, no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
});
