import { beforeAll, describe, expect, it } from 'vitest';

// The Packaging tab's pure helpers. The file is a browser script: loading it
// only registers the tab, so a stand-in Planner is enough.
let helpers: any;

beforeAll(async () => {
  (globalThis as any).Planner = {
    registerTab: (_name: string, render: any) => (helpers = render.helpers),
  };
  // @ts-expect-error a plain script, with no types
  await import('../public/plan-packaging.js');
});

describe('chapters', () => {
  it('starts each section where the ones before it end', () => {
    const sections = [
      { name: 'Arrival', target_sec: 45 },
      { name: '  ', target_sec: 3600 },
      { name: 'Outro' },
    ];
    expect(helpers.deriveChapters(sections)).toBe('00:00 Arrival\n00:45 Section 2\n1:00:45 Outro');
  });

  it('is empty with no sections', () => {
    expect(helpers.deriveChapters([])).toBe('');
  });

  it('accepts chapters YouTube would', () => {
    expect(helpers.chapterProblems('00:00 One\n00:10 Two\n1:00:00 Three')).toEqual([]);
  });

  it('reports too few, a late start and short or unordered chapters', () => {
    expect(helpers.chapterProblems('just words')).toHaveLength(1);
    expect(helpers.chapterProblems('00:05 One\n00:30 Two\n01:00 Three')).toEqual([
      'The first chapter must start at 00:00.',
    ]);
    expect(helpers.chapterProblems('00:00 One\n00:00 Two\n01:00 Three')).toHaveLength(1);
  });
});

describe('tags', () => {
  it('splits on commas and new lines, dropping blanks', () => {
    expect(helpers.parseTags(' road trip, harbour,,\nferry ')).toEqual(['road trip', 'harbour', 'ferry']);
  });

  it('counts separators and quotes the way YouTube does', () => {
    expect(helpers.tagLength(['road trip', 'ferry'])).toBe(9 + 2 + 1 + 5);
    expect(helpers.tagLength([])).toBe(0);
  });
});
