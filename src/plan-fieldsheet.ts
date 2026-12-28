// Field sheet export and import (PLAN.md "Phase P"), mounted at /api/plans.
// The page itself is built in plan-fieldsheet-page.ts.
import { Hono } from 'hono';
import { applyChecks } from './plan-doc';
import { EXPORT_VERSION, fieldSheetHtml } from './plan-fieldsheet-page';
import { readBody, INVALID_BODY, type PlanEnv } from './planner';

// Far more checkboxes than a plan of the maximum size would realistically hold.
export const MAX_PROGRESS_IDS = 5000;

export const planFieldsheet = new Hono<PlanEnv>();

// ASCII only, so it is safe in a header.
const fileName = (title: string) => {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-+|-+$/g, '');
  return `field-sheet-${slug || 'plan'}.html`;
};

planFieldsheet.get('/:id/field-sheet', async (c) => {
  const id = c.req.param('id');
  const row = await c.env.DB.prepare(
    'SELECT working_title, location, plan_json FROM videos WHERE id = ? AND user_id = ?'
  )
    .bind(id, c.var.tenant.userId)
    .first<{ working_title: string; location: string | null; plan_json: string }>();
  if (!row) return c.json({ error: 'not found' }, 404);

  const { working_title, location, plan_json } = row;
  const html = fieldSheetHtml({ id, working_title, location, doc: JSON.parse(plan_json) }, new Date().toISOString());
  return c.body(html, 200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Disposition': `attachment; filename="${fileName(working_title)}"`,
    'Cache-Control': 'no-store',
  });
});

// Body: the progress file, { plan_id, export_version, exported_at, checked: [ids] }.
// Only ticks boxes. Nothing is unticked, added or removed, and a box that was
// already ticked keeps its time, so importing twice changes nothing.
planFieldsheet.post('/:id/field-sheet/import', async (c) => {
  const id = c.req.param('id');
  const body = await readBody(c.req);
  if (!body) return c.json(INVALID_BODY, 400);
  const { plan_id, export_version, checked } = body;
  if (typeof plan_id !== 'string' || !Array.isArray(checked) || !checked.every((i) => typeof i === 'string')) {
    return c.json({ error: 'this is not a field sheet progress file' }, 400);
  }
  if (export_version !== EXPORT_VERSION) {
    return c.json({ error: 'this progress file is from a different version of the field sheet' }, 400);
  }
  if (plan_id !== id) return c.json({ error: 'this progress file is for a different plan' }, 400);
  const ids = [...new Set(checked as string[])];
  if (ids.length > MAX_PROGRESS_IDS) return c.json({ error: 'the progress file has too many items' }, 400);

  const result = await applyChecks(
    c.env.DB,
    c.var.tenant.userId,
    id,
    ids.map((itemId) => ({ id: itemId, checked: true }))
  );
  if (result === 'not found') return c.json({ error: 'not found' }, 404);
  if (result === 'conflict') return c.json({ error: 'the plan is changing, try again' }, 503);
  return c.json(result);
});
