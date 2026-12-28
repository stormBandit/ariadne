// The plan document: whole-document saves with optimistic concurrency, and
// checkbox updates merged by item id. Mounted at /api/plans.
import { Hono } from 'hono';
import { readBody, INVALID_BODY, type Body, type PlanEnv } from './planner';

export const MAX_DOC_BYTES = 200_000;
export const MAX_CHECKS = 500;
const MAX_DEPTH = 12;
const ITEM_ID = /^[A-Za-z0-9_-]{1,64}$/;
// Attempts at a checkbox merge before giving up on a plan that keeps changing.
const MERGE_ATTEMPTS = 3;

const isObject = (value: unknown): value is Body =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

type Rule = [test: (value: unknown) => boolean, expected: string];

const text: Rule = [(v) => typeof v === 'string', 'text'];
const flag: Rule = [(v) => typeof v === 'boolean', 'true or false'];
const timestamp: Rule = [(v) => v === null || typeof v === 'string', 'a timestamp or null'];
const seconds: Rule = [(v) => Number.isInteger(v) && (v as number) >= 0, 'a whole number of seconds'];
const check = { checked: flag, checked_at: timestamp };

// Types of the known fields of each list's items. A field may be left out, and
// fields not named here are kept as they are.
const ITEM_RULES: Record<string, Record<string, Rule>> = {
  hook_beats: { label: text, script: text, shot_note: text, ...check },
  sections: { name: text, target_sec: seconds, transition_note: text },
  talking_points: { text, ...check },
  shots: {
    text,
    kind: [(v) => v === 'vlog' || v === 'broll', 'vlog or broll'],
    must_get: flag,
    role: [(v) => v === null || v === 'thumbnail_frame' || v === 'payoff_reaction', 'a shot role or null'],
    ...check,
  },
  prepublish: { text, ...check },
};

// Returns what is wrong with the items of one list, or null.
function checkList(value: unknown, name: string): string | null {
  if (!Array.isArray(value)) return `${name} must be a list`;
  for (const item of value) {
    if (!isObject(item)) return `${name} items must be objects`;
    if (typeof item.id !== 'string' || !ITEM_ID.test(item.id)) return `every ${name} item needs an id`;
    for (const [field, [test, expected]] of Object.entries(ITEM_RULES[name])) {
      if (item[field] !== undefined && !test(item[field])) return `${name} ${field} must be ${expected}`;
    }
  }
  return null;
}

// Ids are what checkbox saves and the field sheet match on, so none may repeat
// anywhere in the document. Also bounds nesting.
function checkIds(value: unknown, seen: Set<unknown>, depth: number): string | null {
  if (value === null || typeof value !== 'object') return null;
  if (depth > MAX_DEPTH) return 'document is nested too deeply';
  if (isObject(value) && value.id !== undefined) {
    if (seen.has(value.id)) return `duplicate item id: ${String(value.id)}`;
    seen.add(value.id);
  }
  for (const child of Object.values(value)) {
    const error = checkIds(child, seen, depth + 1);
    if (error) return error;
  }
  return null;
}

export function validateDoc(doc: unknown): string | null {
  if (!isObject(doc) || doc.schema !== 1) return 'doc must be a schema 1 plan document';
  for (const name of ['hook_beats', 'sections', 'prepublish']) {
    const error = checkList(doc[name], name);
    if (error) return error;
  }
  for (const section of doc.sections as Body[]) {
    const error = checkList(section.talking_points, 'talking_points') ?? checkList(section.shots, 'shots');
    if (error) return error;
  }
  if (doc.description_draft !== undefined && typeof doc.description_draft !== 'string') {
    return 'description_draft must be text';
  }
  if (doc.tags !== undefined && !(Array.isArray(doc.tags) && doc.tags.every((t) => typeof t === 'string'))) {
    return 'tags must be a list of text';
  }
  return checkIds(doc, new Set(), 0);
}

export interface Check {
  id: string;
  checked: boolean;
  checked_at?: string | null;
}

// The items of a stored document that have a checkbox, by id. Tolerates lists a
// template left out.
function checkableItems(doc: any): Map<string, Body> {
  const sections: any[] = doc.sections ?? [];
  const items: Body[] = [
    ...(doc.hook_beats ?? []),
    ...sections.flatMap((s) => [...(s.talking_points ?? []), ...(s.shots ?? [])]),
    ...(doc.prepublish ?? []),
  ];
  return new Map(items.map((item) => [item.id as string, item]));
}

function findDoc(db: D1Database, userId: string, id: string) {
  return db
    .prepare('SELECT plan_json, plan_version FROM videos WHERE id = ? AND user_id = ?')
    .bind(id, userId)
    .first<{ plan_json: string; plan_version: number }>();
}

// Writes the document only if it is still at `version`. False if it isn't.
async function writeDoc(db: D1Database, userId: string, id: string, json: string, version: number) {
  const { meta } = await db
    .prepare(
      `UPDATE videos SET plan_json = ?, plan_version = plan_version + 1, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND user_id = ? AND plan_version = ?`
    )
    .bind(json, id, userId, version)
    .run();
  return meta.changes > 0;
}

// Sets checkboxes by item id. Nothing is added or removed, and ids that are no
// longer in the plan are only counted. Writes nothing if nothing changes.
export async function applyChecks(db: D1Database, userId: string, id: string, checks: Check[]) {
  for (let attempt = 0; attempt < MERGE_ATTEMPTS; attempt++) {
    const row = await findDoc(db, userId, id);
    if (!row) return 'not found' as const;
    const doc = JSON.parse(row.plan_json);
    const items = checkableItems(doc);

    let updated = 0;
    let unknown = 0;
    let changed = false;
    for (const { id: itemId, checked, checked_at } of checks) {
      const item = items.get(itemId);
      if (!item) {
        unknown++;
        continue;
      }
      updated++;
      // An unchecked box has no time. A box that stays checked keeps its time
      // unless a new one is sent.
      const at = !checked ? null : (checked_at ?? (item.checked ? item.checked_at : null) ?? new Date().toISOString());
      if (item.checked === checked && (item.checked_at ?? null) === at) continue;
      item.checked = checked;
      item.checked_at = at;
      changed = true;
    }

    const previous_version = row.plan_version;
    if (!changed) return { previous_version, plan_version: previous_version, updated, unknown };
    if (await writeDoc(db, userId, id, JSON.stringify(doc), previous_version)) {
      return { previous_version, plan_version: previous_version + 1, updated, unknown };
    }
  }
  return 'conflict' as const;
}

function isCheck(value: unknown): value is Check {
  if (!isObject(value)) return false;
  const { id, checked, checked_at } = value;
  if (typeof id !== 'string' || typeof checked !== 'boolean') return false;
  return checked_at == null || (typeof checked_at === 'string' && checked_at.length <= 40);
}

export const planDoc = new Hono<PlanEnv>();

// Body: { base_version, doc }. base_version is the plan_version the edit started
// from. If the plan has moved on, nothing is written and the response is a 409
// carrying the current document and version.
planDoc.put('/:id/doc', async (c) => {
  const { userId } = c.var.tenant;
  const id = c.req.param('id');
  const body = await readBody(c.req);
  if (!body) return c.json(INVALID_BODY, 400);
  const { base_version, doc } = body;
  if (!Number.isInteger(base_version)) return c.json({ error: 'base_version is required' }, 400);
  const invalid = validateDoc(doc);
  if (invalid) return c.json({ error: invalid }, 400);
  const json = JSON.stringify(doc);
  if (new TextEncoder().encode(json).length > MAX_DOC_BYTES) return c.json({ error: 'the plan is too large' }, 413);

  if (await writeDoc(c.env.DB, userId, id, json, base_version as number)) {
    return c.json({ plan_version: (base_version as number) + 1 });
  }
  const current = await findDoc(c.env.DB, userId, id);
  if (!current) return c.json({ error: 'not found' }, 404);
  return c.json(
    {
      error: 'the plan was changed somewhere else',
      plan_version: current.plan_version,
      doc: JSON.parse(current.plan_json),
    },
    409
  );
});

// Body: [{ id, checked, checked_at? }]. previous_version is the version the
// merge was applied on top of, so a client can tell whether anything else
// changed the plan since it last read it.
planDoc.patch('/:id/checks', async (c) => {
  const checks = await c.req.json().catch(() => null);
  if (!Array.isArray(checks) || checks.length === 0 || checks.length > MAX_CHECKS || !checks.every(isCheck)) {
    return c.json({ error: `body must be a list of 1 to ${MAX_CHECKS} {id, checked, checked_at} entries` }, 400);
  }
  const result = await applyChecks(c.env.DB, c.var.tenant.userId, c.req.param('id'), checks);
  if (result === 'not found') return c.json({ error: 'not found' }, 404);
  if (result === 'conflict') return c.json({ error: 'the plan is changing, try again' }, 503);
  return c.json(result);
});
