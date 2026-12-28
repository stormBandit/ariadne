// The Pre-publish tab's rules (public/plan-prepublish.js), and that the plan
// APIs keep what it relies on.
import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { app } from './index';
import { applySchema } from './test-schema';

type Item = { id?: string; text: string; checked?: boolean; kind?: string };
let logic: {
  TEMPLATE_TEXT: string;
  findDisclosure: (items: Item[]) => Item | undefined;
  progress: (items: Item[], flagged: boolean) => { done: number; total: number };
};

beforeAll(async () => {
  await applySchema(env.DB);
  // The script registers its tab as it loads; nothing renders here.
  Object.assign(globalThis, { Planner: { registerTab: () => {} } });
  // @ts-expect-error a browser script with no types
  await import('../public/plan-prepublish.js');
  logic = (globalThis as any).PrepublishLogic;
});

async function call(method: string, path: string, body?: unknown) {
  const res = await app.request(
    path,
    { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined },
    env
  );
  expect(res.ok).toBe(true);
  return (await res.json()) as any;
}

describe('disclosure item', () => {
  it('is found in a plan made from the default template', async () => {
    const plan = await call('POST', '/api/plans', { working_title: 'Sample', disclosure_flag: true });
    expect(logic.findDisclosure(plan.doc.prepublish)?.text).toBe(logic.TEMPLATE_TEXT);
  });

  it('prefers the marked item, and is missing when there is none', () => {
    const marked = { text: 'Say it was gifted', kind: 'disclosure' };
    expect(logic.findDisclosure([{ text: logic.TEMPLATE_TEXT }, marked])).toBe(marked);
    expect(logic.findDisclosure([{ text: 'Payoff lands' }])).toBeUndefined();
  });

  it('keeps its mark through a save and a duplicate', async () => {
    const plan = await call('POST', '/api/plans', { working_title: 'Sample' });
    const item = logic.findDisclosure(plan.doc.prepublish)!;
    Object.assign(item, { kind: 'disclosure', text: 'Say it was gifted' });
    await call('PUT', `/api/plans/${plan.id}/doc`, { base_version: plan.plan_version, doc: plan.doc });
    const copy = await call('POST', `/api/plans/${plan.id}/duplicate`);
    expect(logic.findDisclosure(copy.doc.prepublish)?.text).toBe('Say it was gifted');
  });
});

describe('progress', () => {
  const items: Item[] = [
    { text: 'one', checked: true },
    { text: 'two', checked: false },
    { text: 'gifted', kind: 'disclosure', checked: false },
  ];

  it('counts the disclosure item only when the plan is flagged', () => {
    expect(logic.progress(items, true)).toEqual({ done: 1, total: 3 });
    expect(logic.progress(items, false)).toEqual({ done: 1, total: 2 });
    expect(logic.progress([], false)).toEqual({ done: 0, total: 0 });
  });
});
