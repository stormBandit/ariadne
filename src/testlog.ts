// Test log: quick entry and bulk paste of YouTube Test & Compare and
// third-party test results, plus a "what wins" roll-up. Writes the same
// tests/test_variants tables as the video page; mounted at /api/test-log by
// index.ts so the tenant middleware there has already run. No outbound calls.
import { Hono } from 'hono';
import type { Tenant } from './tenant';

export const SOURCES = ['youtube', 'thumbnailtest', 'tubebuddy', 'vidiq', 'other'];
const SOURCE_ALIASES: Record<string, string> = { '': 'youtube', yt: 'youtube', native: 'youtube' };
// YouTube reports "Winner", "Performed same" or "Inconclusive"; the last two
// are both stored as status 'inconclusive'. Blank means "decide from scores".
const RESULTS: Record<string, 'auto' | 'winner' | 'none'> = {
  '': 'auto',
  winner: 'winner',
  same: 'none',
  'performed same': 'none',
  inconclusive: 'none',
};
const MAX_VARIANTS = 10;
export const MAX_IMPORT_ROWS = 100;

interface Variant {
  value: string;
  score: number | null;
}

interface LogEntry {
  video_id: string;
  video_title: string;
  test_type: 'title' | 'thumbnail';
  source: string;
  status: 'conclusive' | 'inconclusive';
  end_date: string | null; // null = not given; saved as today
  winner_traits: string | null;
  notes: string | null;
  variants: Variant[];
}

interface Video {
  video_id: string;
  title: string;
}

type Input = Record<string, unknown>;

const text = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '');

// The variant with the strictly highest score, or -1 if there isn't one.
export function topIndex(scores: Array<number | null>): number {
  let best = -1;
  let tied = false;
  scores.forEach((score, i) => {
    if (score === null) return;
    if (best === -1 || score > (scores[best] as number)) {
      best = i;
      tied = false;
    } else if (score === scores[best]) tied = true;
  });
  return tied ? -1 : best;
}

// Accepts a video id, a YouTube/Studio URL, or the exact title.
function findVideo(videos: Video[], ref: string): Video | string {
  if (!ref) return 'video is required';
  const id = ref.match(/(?:[?&]v=|youtu\.be\/|\/shorts\/|\/video\/)([\w-]+)/)?.[1] ?? ref;
  const byId = videos.find((v) => v.video_id === id);
  if (byId) return byId;
  const byTitle = videos.filter((v) => v.title.trim().toLowerCase() === ref.toLowerCase());
  if (byTitle.length === 1) return byTitle[0];
  return byTitle.length ? `more than one video is titled "${ref}", use its ID` : `no video matches "${ref}"`;
}

function isDate(value: string) {
  const time = Date.parse(`${value}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(time) && new Date(time).toISOString().startsWith(value);
}

function readEntry(input: Input, videos: Video[]): LogEntry | string {
  const video = findVideo(videos, text(input.video));
  if (typeof video === 'string') return video;

  const test_type = text(input.test_type).toLowerCase();
  if (test_type !== 'title' && test_type !== 'thumbnail') return 'type must be title or thumbnail';

  const rawSource = text(input.source).toLowerCase();
  const source = SOURCE_ALIASES[rawSource] ?? rawSource;
  if (!SOURCES.includes(source)) return `source must be one of: ${SOURCES.join(', ')}`;

  const end_date = text(input.end_date) || null;
  if (end_date && !isDate(end_date)) return 'end date must be a real YYYY-MM-DD date';

  if (!Array.isArray(input.variants)) return 'at least 2 options are required';
  const variants: Variant[] = [];
  for (const item of input.variants as Input[]) {
    const value = text(item?.value);
    const rawScore = text(item?.score).replace(/%$/, '');
    if (!value && !rawScore) continue;
    if (!value) return 'every score needs an option next to it';
    const score = rawScore ? Number(rawScore) : null;
    if (score !== null && !(score >= 0 && score <= 100)) return `score "${rawScore}" must be a number from 0 to 100`;
    variants.push({ value, score });
  }
  if (variants.length < 2) return 'at least 2 options are required';
  if (variants.length > MAX_VARIANTS) return `at most ${MAX_VARIANTS} options`;

  const result = RESULTS[text(input.result).toLowerCase()];
  if (!result) return 'result must be blank, winner, same or inconclusive';
  const hasTop = topIndex(variants.map((v) => v.score)) !== -1;
  if (result === 'winner' && !hasTop) return 'a winner needs one option with a higher score than the rest';

  const traits = [
    ...new Set(
      text(input.winner_traits)
        .toLowerCase()
        .split(/[;,]/)
        .map((t) => t.trim())
        .filter(Boolean)
    ),
  ];

  return {
    video_id: video.video_id,
    video_title: video.title,
    test_type,
    source,
    status: result !== 'none' && hasTop ? 'conclusive' : 'inconclusive',
    end_date,
    winner_traits: traits.join(', ') || null,
    notes: text(input.notes) || null,
    variants,
  };
}

// Small CSV reader: quoted fields, "" escapes. Tab-separated text (copied from
// a spreadsheet) is detected by the presence of a tab. `line` is where each
// row starts in the pasted text.
export function parseRows(source: string): Array<{ line: number; cells: string[] }> {
  const delimiter = source.includes('\t') ? '\t' : ',';
  const rows: Array<{ line: number; cells: string[] }> = [];
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let start = 1;
  const endRow = () => {
    cells.push(cell.trim());
    if (cells.some(Boolean)) rows.push({ line: start, cells });
    cells = [];
    cell = '';
  };
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (char === '\n') line++;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (source[i + 1] === '"') cell += source[++i];
      else quoted = false;
    } else if (char === '"' && !cell.trim()) {
      quoted = true;
      cell = '';
    } else if (char === delimiter) {
      cells.push(cell.trim());
      cell = '';
    } else if (char === '\n') {
      endRow();
      start = line;
    } else cell += char;
  }
  endRow();
  return rows;
}

// Column order: video, type, source, end date, result, winner traits, then
// option/score pairs.
function rowToInput(cells: string[]): Input {
  const [video, test_type, source, end_date, result, winner_traits, ...rest] = cells;
  const variants = [];
  for (let i = 0; i < rest.length; i += 2) variants.push({ value: rest[i], score: rest[i + 1] });
  return { video, test_type, source, end_date, result, winner_traits, variants };
}

async function loadVideos(db: D1Database, userId: string): Promise<Video[]> {
  const { results } = await db
    .prepare('SELECT video_id, title FROM youtube_videos WHERE user_id = ?')
    .bind(userId)
    .all<Video>();
  return results;
}

interface StoredTest {
  id: number;
  content_id: string;
  video_title: string;
  test_type: string;
  status: string;
  source: string | null;
  end_date: string | null;
  notes: string | null;
  winner_traits: string | null;
}

interface StoredVariant {
  test_id: number;
  value: string;
  watch_time_share: number | null;
}

async function loadTests(db: D1Database, userId: string) {
  const { results: tests } = await db
    .prepare(
      `SELECT t.*, v.title AS video_title FROM tests t
       JOIN youtube_videos v ON v.video_id = t.content_id AND v.user_id = t.user_id
       WHERE t.user_id = ? ORDER BY t.end_date DESC NULLS FIRST, t.id DESC`
    )
    .bind(userId)
    .all<StoredTest>();
  // id order is the order the options were entered in.
  const { results: variants } = await db
    .prepare('SELECT test_id, value, watch_time_share FROM test_variants WHERE user_id = ? ORDER BY id')
    .bind(userId)
    .all<StoredVariant>();
  const byTest = new Map<number, StoredVariant[]>();
  for (const v of variants) byTest.set(v.test_id, [...(byTest.get(v.test_id) ?? []), v]);
  return tests.map((test) => {
    const own = byTest.get(test.id) ?? [];
    const winner = test.status === 'conclusive' ? topIndex(own.map((v) => v.watch_time_share)) : -1;
    return { ...test, variants: own, winner_index: winner === -1 ? null : winner };
  });
}

// Identifies a result so that pasting the same text twice doesn't double it.
function sameResult(a: LogEntry, b: { video_id: string; test_type: string; end_date: string | null; values: string[] }) {
  return (
    a.video_id === b.video_id &&
    a.test_type === b.test_type &&
    (a.end_date === null || b.end_date === null || a.end_date === b.end_date) &&
    JSON.stringify(a.variants.map((v) => v.value)) === JSON.stringify(b.values)
  );
}

// One batch is one transaction, so a paste is saved in full or not at all. The
// variant inserts find their test as the newest one, which holds inside it.
async function save(db: D1Database, userId: string, entries: LogEntry[]) {
  const today = new Date().toISOString().slice(0, 10);
  await db.batch(
    entries.flatMap((e) => [
      db
        .prepare(
          `INSERT INTO tests (user_id, content_id, test_type, status, end_date, notes, source, winner_traits)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(userId, e.video_id, e.test_type, e.status, e.end_date ?? today, e.notes, e.source, e.winner_traits),
      ...e.variants.map((v) =>
        db
          .prepare(
            `INSERT INTO test_variants (user_id, test_id, value, watch_time_share)
             SELECT ?1, MAX(id), ?2, ?3 FROM tests WHERE user_id = ?1`
          )
          .bind(userId, v.value, v.score)
      ),
    ])
  );
}

// Things that can be read off a title without anyone tagging it.
const TITLE_TRAITS: Array<[string, (title: string) => boolean]> = [
  ['Has a number', (t) => /\d/.test(t)],
  ['Asks a question', (t) => t.includes('?')],
  ['Has an exclamation mark', (t) => t.includes('!')],
  ['Has a word in ALL CAPS', (t) => /(?<!\p{L})\p{Lu}{3,}(?!\p{L})/u.test(t)],
  ['Has an emoji', (t) => /\p{Extended_Pictographic}/u.test(t)],
  ['Has brackets', (t) => /[([]/.test(t)],
  ['50 characters or fewer', (t) => [...t].length <= 50],
];

type LoadedTest = Awaited<ReturnType<typeof loadTests>>[number];

// Counts over finished tests. Raw "x of y" numbers only: one channel's sample
// is too small for percentages to mean much.
export function summarize(tests: LoadedTest[]) {
  const finished = tests.filter((t) => t.end_date);
  const decided = finished.filter((t) => t.winner_index !== null);

  const group = (key: (t: LoadedTest) => string) => {
    const counts = new Map<string, { name: string; tests: number; winners: number }>();
    for (const test of finished) {
      const name = key(test);
      const row = counts.get(name) ?? { name, tests: 0, winners: 0 };
      row.tests++;
      if (test.winner_index !== null) row.winners++;
      counts.set(name, row);
    }
    return [...counts.values()].sort((a, b) => b.tests - a.tests);
  };

  // A title trait is only informative where some options had it and some didn't.
  const title_traits = TITLE_TRAITS.map(([name, has]) => {
    let compared = 0;
    let won = 0;
    for (const test of decided.filter((t) => t.test_type === 'title')) {
      const flags = test.variants.map((v) => has(v.value));
      if (flags.every((f) => f === flags[0])) continue;
      compared++;
      if (flags[test.winner_index as number]) won++;
    }
    return { name, compared, won };
  }).filter((t) => t.compared > 0);

  const tags = new Map<string, { name: string; test_type: string; wins: number }>();
  for (const test of decided) {
    for (const name of test.winner_traits?.split(', ') ?? []) {
      const key = `${test.test_type}:${name}`;
      const row = tags.get(key) ?? { name, test_type: test.test_type, wins: 0 };
      row.wins++;
      tags.set(key, row);
    }
  }

  return {
    finished: finished.length,
    winners: decided.length,
    // The first option is the original, by the convention the form states.
    original_wins: decided.filter((t) => t.winner_index === 0).length,
    by_type: group((t) => t.test_type),
    by_source: group((t) => t.source ?? 'not recorded'),
    title_traits,
    winner_tags: [...tags.values()].sort((a, b) => b.wins - a.wins || a.name.localeCompare(b.name)),
  };
}

export const testLog = new Hono<{ Bindings: { DB: D1Database }; Variables: { tenant: Tenant } }>();

testLog.get('/', async (c) => {
  const tests = await loadTests(c.env.DB, c.var.tenant.userId);
  return c.json({ tests, summary: summarize(tests) });
});

testLog.post('/', async (c) => {
  const body = await c.req.json<Input>().catch(() => null);
  if (!body || typeof body !== 'object') return c.json({ error: 'invalid JSON body' }, 400);
  const { userId } = c.var.tenant;
  const videos = await loadVideos(c.env.DB, userId);
  const entry = readEntry(body, videos);
  if (typeof entry === 'string') return c.json({ error: entry }, 400);
  await save(c.env.DB, userId, [entry]);
  return c.json(entry, 201);
});

// Body: { text, dry_run }. Nothing is written for a dry run, or if any row has
// an error.
testLog.post('/import', async (c) => {
  const body = await c.req.json<Input>().catch(() => null);
  if (!body || typeof body.text !== 'string') return c.json({ error: 'text is required' }, 400);
  let parsed = parseRows(body.text);
  if (parsed[0]?.cells[0].toLowerCase() === 'video') parsed = parsed.slice(1); // header row
  if (!parsed.length) return c.json({ error: 'nothing to import' }, 400);
  if (parsed.length > MAX_IMPORT_ROWS) {
    return c.json({ error: `paste at most ${MAX_IMPORT_ROWS} rows at a time` }, 400);
  }

  const { userId } = c.var.tenant;
  const videos = await loadVideos(c.env.DB, userId);
  const seen = (await loadTests(c.env.DB, userId)).map((t) => ({
    video_id: t.content_id,
    test_type: t.test_type,
    end_date: t.end_date,
    values: t.variants.map((v) => v.value),
  }));
  const entries: LogEntry[] = [];
  const rows = parsed.map(({ line, cells }) => {
    const entry = readEntry(rowToInput(cells), videos);
    if (typeof entry === 'string') return { line, error: entry };
    if (seen.some((s) => sameResult(entry, s))) return { line, error: 'already logged' };
    seen.push({ ...entry, values: entry.variants.map((v) => v.value) });
    entries.push(entry);
    return { line, entry };
  });

  const write = !body.dry_run && entries.length === rows.length;
  if (write) await save(c.env.DB, userId, entries);
  return c.json({ rows, imported: write ? entries.length : 0 });
});
