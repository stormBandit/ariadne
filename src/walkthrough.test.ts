// The Walkthrough tab's duration and pace maths. The tab is a browser script
// that registers itself with Planner, so a stand-in catches what it registers.
import { beforeAll, describe, expect, it } from 'vitest';

interface Walkthrough {
  parseDuration(value: string): number | null | undefined;
  formatDuration(sec: number): string;
  pace(
    sections: { target_sec?: number }[],
    targetSec: number | null
  ): { planned: number; over: boolean; untimed: number; text: string; note: string };
}

let tab: Walkthrough;

beforeAll(async () => {
  Object.assign(globalThis, {
    Planner: { registerTab: (_name: string, render: Walkthrough) => (tab = render) },
  });
  // @ts-expect-error a plain script with no types
  await import('../public/plan-walkthrough.js');
});

describe('walkthrough durations', () => {
  it('reads minutes or m:ss as seconds', () => {
    expect(tab.parseDuration('2')).toBe(120);
    expect(tab.parseDuration(' 2.5 ')).toBe(150);
    expect(tab.parseDuration('.5')).toBe(30);
    expect(tab.parseDuration('2:30')).toBe(150);
    expect(tab.parseDuration(':45')).toBe(45);
  });

  it('treats blank as no target and refuses anything else', () => {
    expect(tab.parseDuration('  ')).toBeNull();
    for (const bad of ['abc', '2:75', '2:5', '-1', '1:2:3', '.']) {
      expect(tab.parseDuration(bad)).toBeUndefined();
    }
  });

  it('writes seconds as m:ss', () => {
    expect(tab.formatDuration(0)).toBe('0:00');
    expect(tab.formatDuration(65)).toBe('1:05');
    expect(tab.formatDuration(3600)).toBe('60:00');
  });
});

describe('walkthrough pace budget', () => {
  it('reports the time left under budget', () => {
    const result = tab.pace([{ target_sec: 120 }, { target_sec: 90 }], 600);
    expect(result).toMatchObject({ planned: 210, over: false, untimed: 0, note: '' });
    expect(result.text).toBe('3:30 planned of 10:00, 6:30 left.');
  });

  it('is not over when exactly on target', () => {
    expect(tab.pace([{ target_sec: 600 }], 600).over).toBe(false);
  });

  it('warns when over budget', () => {
    const result = tab.pace([{ target_sec: 400 }, { target_sec: 290 }], 600);
    expect(result.over).toBe(true);
    expect(result.text).toBe('Over budget by 1:30: 11:30 planned, target 10:00.');
  });

  it('counts sections without a time', () => {
    expect(tab.pace([{ target_sec: 0 }, {}], 600).note).toBe('2 sections have no time yet.');
    expect(tab.pace([{}], 600).note).toBe('1 section has no time yet.');
  });

  it('cannot be over with no target length', () => {
    for (const target of [null, 0]) {
      const result = tab.pace([{ target_sec: 900 }], target);
      expect(result.over).toBe(false);
      expect(result.text).toContain('Set a target length');
    }
  });
});
