// One-time import of markdown vlog plans and the video review tracker into the
// planner (PLAN.md sub-phase P4). Throwaway migration glue for one house
// template, not a general markdown importer. No file or process access here, so
// the tests can run it: import-plans.mjs does the reading.

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
const LIMITS = { title: 500, keyword: 200, short: 100, notes: 2000, overlay: 500 };
const MAX_CONCEPTS = 10;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const HOOK_LABELS = ['0-7s confirm the click', '7-25s establish and make it personal', '25-30s open loop'];

// Returns the origin of a server on this machine, or throws. The import must
// never reach a deployed app.
export function localOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`not a URL: ${value}`);
  }
  if (!['http:', 'https:'].includes(url.protocol) || !LOCAL_HOSTS.includes(url.hostname) || url.username) {
    throw new Error(`refusing to import into ${url.host}: only localhost, 127.0.0.1 or [::1] are allowed`);
  }
  return url.origin;
}

export const isPlanFile = (name) => /_Vlog_Plan\.md$/.test(name);
export const TRACKER_FILE = 'Video_Review_Tracker.md';

const newId = (prefix) => `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
const plain = (text) => text.replace(/\*\*|__|~~|`/g, '').trim();
const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 3)}...` : text);

// Splits markdown into one block per heading, each with its own lines.
function blocks(markdown) {
  const result = [{ level: 0, heading: '', lines: [] }];
  for (const line of markdown.replace(/\r/g, '').split('\n')) {
    const match = /^(#{1,6})\s+(.*)$/.exec(line);
    if (match) result.push({ level: match[1].length, heading: plain(match[2]), lines: [] });
    else if (!/^---+\s*$/.test(line)) result.at(-1).lines.push(line);
  }
  return result;
}

// "(0:30 to 2:30)" -> 120. Zero when there is no usable range.
export function rangeSeconds(text) {
  const match = /(\d{1,3}):(\d{2})\s*(?:to|-)\s*~?(\d{1,3}):(\d{2})/.exec(text);
  if (!match) return 0;
  const [, m1, s1, m2, s2] = match.map(Number);
  return Math.max(0, m2 * 60 + s2 - (m1 * 60 + s1));
}

// "Target length: 16 to 20 min" -> the middle of the range, in seconds.
export function targetLength(text) {
  const match = /target(?:\s+length)?:?\s*[^.\n]*?~?(\d{1,3})(?:\s*(?:to|-)\s*~?(\d{1,3}))?\s*min/i.exec(text);
  if (!match) return null;
  return Math.round(((Number(match[1]) + Number(match[2] ?? match[1])) / 2) * 60);
}

// Splits a shot list at commas and sentence ends that are not inside brackets
// or quotes.
export function splitShots(text) {
  const parts = [];
  let depth = 0;
  let quoted = false;
  let current = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') quoted = !quoted;
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    const boundary = ch === ',' || ch === ';' || (ch === '.' && /^\s+[A-Z]/.test(text.slice(i + 1)));
    // A comma between digits is part of a number.
    const inNumber = ch === ',' && /\d/.test(text[i - 1] ?? '') && /\d/.test(text[i + 1] ?? '');
    if (boundary && !inNumber && depth <= 0 && !quoted) {
      parts.push(current);
      current = '';
    } else current += ch;
  }
  parts.push(current);
  return parts
    .map((part) => part.trim().replace(/^(?:and|then)\s+/i, '').replace(/\.$/, ''))
    .filter((part) => part.length > 2)
    .map((part) => part[0].toUpperCase() + part.slice(1));
}

const shot = (text, extra = {}) => ({
  id: newId('sh'), kind: 'vlog', text, must_get: false, role: null, checked: false, checked_at: null, ...extra,
});
const point = (text) => ({ id: newId('tp'), text, checked: false, checked_at: null });
const section = (name, target_sec = 0) => ({
  id: newId('s'), name, target_sec, transition_note: '', talking_points: [], shots: [],
});

// Fills a section from its bullet list.
function fillSection(target, lines) {
  // Join wrapped and indented lines onto the item they continue.
  const items = [];
  let talking = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    const numbered = /^\d+\.\s+(.*)$/.exec(line);
    const quote = /^>\s?(.*)$/.exec(line);
    if (bullet) items.push({ text: bullet[1], talking: false });
    else if (numbered) items.push({ text: numbered[1], talking, numbered: true });
    else if (quote) {
      if (quote[1].trim()) items.push({ text: quote[1], quote: true });
    } else {
      // A bold lead-in decides what a following numbered list is.
      if (/^\*\*/.test(line)) talking = /^\*\*talking points/i.test(line);
      else if (items.at(-1) && /^\s{2,}/.test(raw)) items.at(-1).text += ` ${line}`;
    }
  }

  for (const item of items) {
    let text = plain(item.text);
    // "Brief: ... Shots: ..." keeps the two apart.
    const inline = /^(.*?[.;])\s+(Shots:\s.*)$/.exec(text);
    if (inline) {
      target.talking_points.push(point(inline[1]));
      text = inline[2];
    }
    const labelled = /^([A-Z][^:"]{0,60}?):\s*(.*)$/.exec(text);
    const label = labelled?.[1].toLowerCase() ?? '';
    const body = labelled?.[2] ?? text;
    if (/shots|beats to capture|b-roll/.test(label)) {
      const kind = /b-?roll/.test(label) ? 'broll' : 'vlog';
      for (const part of splitShots(body)) target.shots.push(shot(part, { kind }));
    } else if (label.startsWith('rehook') || label.startsWith('transition')) {
      const into = /\((into\b.*)\)/i.exec(labelled[1])?.[1];
      target.transition_note = [into && `(${into})`, body].filter(Boolean).join(' ');
    } else if (label.startsWith('fun fact')) {
      const about = /\((.*)\)/.exec(labelled[1])?.[1];
      target.talking_points.push(point(about ? `(${about}) ${body}` : body));
    } else if (!item.numbered || item.talking) {
      target.talking_points.push(point(text));
    }
  }
}

// Sorts the cold open into the three timed beats. Returns false if the text had
// no timing marks, in which case it all lands in the first beat.
function fillHook(beats, lines) {
  let beat = 0;
  let marked = false;
  for (const raw of lines) {
    const line = plain(raw.trim().replace(/^[-*]\s+/, ''));
    if (!line || line === '>') continue;
    const quote = line.startsWith('>');
    let text = line.replace(/^>\s*/, '');
    const timed = /^[(\[]?\s*~?(?:0:)?(\d{1,2})s?\s*(?:-|to)\s*~?(?:0:)?\d{1,2}s?\b([^"\])]*)[\])]?:?\s*(.*)$/.exec(text);
    const late = /^[(\[]?\s*(?:before 30s?|open loop)\b[^"\])]*[\])]?:?\s*(.*)$/i.exec(text);
    if (timed || late) {
      marked = true;
      beat = late ? 2 : Number(timed[1]) < 7 ? 0 : Number(timed[1]) < 25 ? 1 : 2;
      text = (late ? late[1] : timed[3]).trim();
      if (!text) continue;
    }
    // Quoted and spoken lines are the script; everything else is direction.
    const spoken = quote || /^["“]/.test(text) || /^[A-Z]+:\s/.test(text) || Boolean(timed);
    const key = spoken && !/^(?:hook check|notes?|delivery)\b/i.test(text) ? 'script' : 'shot_note';
    beats[beat][key] += `${beats[beat][key] ? '\n' : ''}${text}`;
  }
  return marked;
}

function parseTitles(lines, heading) {
  const titles = [];
  let locked = false;
  let recommended = [];
  for (const raw of lines) {
    const line = plain(raw.trim().replace(/^[-*]\s+/, ''));
    if (/^locked\b/i.test(line)) {
      locked = true;
      for (const title of titles) title.candidate = false;
    }
    const pick = /recommend[^#]{0,40}#(\d+)[^#]*?\bvs\.?\s*#(\d+)/i.exec(line);
    if (pick) recommended = [Number(pick[1]), Number(pick[2])];
    const item = /^(?:(\d+)\.|([AB]):)\s+(.+)$/.exec(line);
    if (!item) continue;
    // Drops a character count, or a remark after a dash.
    const text = item[3].split(/\s+[—–]\s+/)[0].replace(/\s*\(\d{1,3}\)$/, '').trim();
    if (!text) continue;
    const found = titles.find((title) => title.text === text);
    if (found) found.candidate ||= Boolean(item[2]);
    else titles.push({ text, number: Number(item[1]), candidate: Boolean(item[2]) });
  }
  if (!locked) for (const title of titles) title.candidate ||= recommended.includes(title.number);
  // "A/B test both" over a list of two needs no other pick.
  if (titles.length === 2 && /test both/i.test(heading)) for (const title of titles) title.candidate = true;
  return titles.map(({ text, candidate }) => ({ text: clip(text, LIMITS.title), is_test_candidate: candidate }));
}

// Reads every table with a Keyword column. A later table's row for the same
// keyword replaces the earlier one.
function parseKeywords(lines, keywords) {
  let header = null;
  for (const raw of lines) {
    if (!raw.trim().startsWith('|')) {
      header = null;
      continue;
    }
    const cells = raw.trim().replace(/^\||\|$/g, '').split('|').map(plain);
    if (cells.every((cell) => /^:?-+:?$/.test(cell))) continue;
    if (!header) {
      header = cells.map((cell) => cell.toLowerCase());
      continue;
    }
    const column = (pattern) => {
      const index = header.findIndex((name) => pattern.test(name));
      return index === -1 ? '' : (cells[index] ?? '');
    };
    const keyword = clip(column(/^keyword/), LIMITS.keyword);
    if (!keyword) continue;
    const score = /(\d{1,3})\s*\/\s*100/.exec(column(/score/)) ?? /^(\d{1,3})$/.exec(column(/score/));
    const exact = column(/exact/);
    const notes = [column(/^notes/), exact && `Exact title matches: ${exact}`].filter(Boolean).join('; ');
    keywords.set(keyword.toLowerCase(), {
      keyword,
      score: score && Number(score[1]) <= 100 ? Number(score[1]) : null,
      volume: clip(column(/volume/), LIMITS.short) || null,
      competition: clip(column(/competition/), LIMITS.short) || null,
      notes: clip(notes, LIMITS.notes) || null,
      is_anchor: false,
    });
  }
}

function parseThumbnails(lines) {
  const bullets = [];
  const paragraphs = [];
  for (const raw of lines) {
    const line = raw.trim();
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    if (bullet) bullets.push(plain(bullet[1]));
    else if (line && !line.startsWith('~~') && !line.startsWith('#')) paragraphs.push(plain(line));
  }
  const concepts = bullets.length ? bullets : [paragraphs.join(' ')].filter(Boolean);
  return concepts
    .filter((concept) => !/^(?:lead with|recommend)/i.test(concept))
    .slice(0, MAX_CONCEPTS)
    .map((concept) => {
      // The words that go on the image, if the concept quotes them.
      const onImage = /\btext\b[^"“]{0,20}["“]([^"”]+)["”]/i.exec(concept)?.[1];
      return { overlay_text: clip(onImage ? onImage.replace(/[.,]$/, '') : concept, LIMITS.overlay) };
    });
}

// Parses one plan file into what the planner can hold, plus a note of what it
// could not place. The whole source is kept on the document either way.
export function parsePlan(name, markdown) {
  const all = blocks(markdown);
  const h1 = all.find((block) => block.level === 1);
  const fields = {
    working_title: clip(
      (h1?.heading ?? name.replace(/_/g, ' ').replace(/\.md$/, '')).split(/\s+[—–]\s+/)[0],
      LIMITS.title
    ),
    status: /^status:[^\n]*\b(editing|in edit)/im.test(markdown) ? 'editing' : 'planning',
    target_length_sec: targetLength(markdown),
  };
  const doc = {
    schema: 1,
    hook_beats: HOOK_LABELS.map((label) => ({
      id: newId('hb'), label, script: '', shot_note: '', checked: false, checked_at: null,
    })),
    sections: [],
    prepublish: [],
    description_draft: '',
    tags: [],
    import_key: `plan:${name}`,
    import_source: markdown,
  };
  const unmapped = [];
  const warnings = [];
  const keywords = new Map();
  const thumbnailFrames = [];
  const editOrder = [];
  const hookLines = [];
  let titleLines = [];
  let titleHeading = '';
  let thumbnails = [];
  let inSegments = false;
  let inDescription = 0;
  let current = null; // the section being filled

  const match = (pattern) => pattern.exec(markdown)?.[1];
  const idea =
    match(/\*\*One-line idea:?\*\*:?[ \t]*(.+)/i) ??
    match(/\*\*(?:1\.\s*)?One-sentence idea:?\*\*:?[ \t]*(?!can you)(.+)/i) ??
    match(/^One-line context:\s*(.+)/im) ??
    h1?.lines.find((line) => line.trim() && !/^status:/i.test(line.trim()))?.trim();
  if (idea) fields.one_line_idea = plain(idea);
  const storyline1 = match(/\*\*Storyline 1\b[^*]*\*\*:?[ \t]*(.+)/i);
  const storyline2 =
    match(/\*\*(?:Storyline 2|Second storyline)\b[^*]*\*\*:?[ \t]*(.+)/i) ?? match(/Two storylines:[^\n]*?\band\b\s+(.+)/i);
  if (storyline1) fields.storyline_1 = plain(storyline1);
  if (storyline2) fields.storyline_2 = plain(storyline2);
  const audience = match(/\*\*Video-level:?\*\*:?[ \t]*(.+)/i);
  if (audience) fields.audience_note = plain(audience);

  // A segment, day stop or outro, from a heading or a bold line.
  const addSections = (heading, lines) => {
    const name = (text) =>
      plain(text)
        .replace(/^(?:segment|stop|day|beat)\s*\d*[^—–:]*[—–:]\s*/i, '')
        .split(/\s*\(|\s+[—–]\s+/)[0]
        .replace(/:$/, '')
        .trim() || plain(text);
    let chunk = { section: null, lines: [] };
    const chunks = [chunk];
    const start = (title, timing) => {
      chunk = { section: section(name(title), rangeSeconds(timing)), lines: [] };
      chunks.push(chunk);
    };
    if (!/^day\b/i.test(heading)) start(heading, heading);
    for (const line of lines) {
      const bold = /^\*\*((?:Stop \d+|Outro)\b.*?)\*\*\s*$/.exec(line.trim());
      if (bold) start(bold[1].startsWith('Outro') ? 'Outro' : bold[1], bold[1]);
      else chunk.lines.push(line);
    }
    for (const { section: target, lines: body } of chunks) {
      if (!target) continue;
      fillSection(target, body);
      doc.sections.push(target);
      current = target;
    }
  };

  for (const block of all) {
    const { level, lines } = block;
    const heading = block.heading.replace(/^\d+\.\s*/, '');
    if (level === 0 || level === 1) {
      inSegments = false;
      inDescription = 0;
      continue;
    }
    if (level === 2) {
      inSegments = /^segment/i.test(heading);
      inDescription = 0;
    }
    if (inDescription && level > inDescription && !/^tags/i.test(heading)) {
      doc.description_draft += `\n\n${lines.join('\n')}`;
    } else if (/^tags/i.test(heading)) {
      const list = lines.map(plain).find((line) => line && !line.startsWith('(') && line.includes(','));
      if (list) doc.tags = list.replace(/\.$/, '').split(',').map((tag) => tag.trim()).filter(Boolean);
    } else if (/^description/i.test(heading)) {
      inDescription = level;
      doc.description_draft = lines.join('\n');
    } else if (/pre-publish (checklist|list)/i.test(heading)) {
      for (const line of lines) {
        const item = /^\s*[-*]\s+\[([ xX])\]\s+(.*)$/.exec(line);
        if (item) {
          const checked = item[1] !== ' ';
          doc.prepublish.push({ id: newId('pp'), text: plain(item[2]), checked, checked_at: null });
        }
      }
    } else if (/^title/i.test(heading)) {
      titleLines = titleLines.concat(lines);
      titleHeading += ` ${heading}`;
    } else if (/^thumbnail frames/i.test(heading)) {
      for (const line of lines) {
        const item = /^\s*[-*]\s+(.*)$/.exec(line);
        if (item) thumbnailFrames.push(plain(item[1]));
      }
    } else if (/^thumbnail/i.test(heading)) {
      thumbnails = thumbnails.concat(parseThumbnails(lines));
    } else if (/keyword/i.test(heading)) {
      parseKeywords(lines, keywords);
    } else if (/^(cold open|intro\b)/i.test(heading)) {
      hookLines.push(...lines);
    } else if (/^idea\b.*storyline|know your audience|pre-production checklist|^packaging/i.test(heading)) {
      // Read above, or only a container for the headings under it.
    } else if (level === 2 && inSegments) {
      // The "## Segments" intro line.
    } else if (/^(segment|day|stop)\s*\d/i.test(heading) || (inSegments && level === 3)) {
      addSections(heading, lines);
    } else if (/^edit order/i.test(heading)) {
      for (const line of lines) {
        const item = /^\s*\d+\.\s+(.*)$/.exec(line);
        if (item) editOrder.push(plain(item[1]));
      }
    } else if (lines.some((line) => line.trim())) {
      unmapped.push(block.heading);
    }
  }

  // A light plan has an edit order where others have segments.
  if (!doc.sections.length && editOrder.length) {
    for (const text of editOrder) {
      const target = section(clip(text.split(/[,.:]/)[0], 80));
      target.talking_points.push(point(text));
      doc.sections.push(target);
    }
    warnings.push('sections made from the edit order, with no shot lists or durations');
  }
  if (thumbnailFrames.length) {
    const target = section('Thumbnail frames');
    target.shots = thumbnailFrames.map((text) => shot(text, { must_get: true, role: 'thumbnail_frame' }));
    doc.sections.push(target);
  }

  const hasTiming = fillHook(doc.hook_beats, hookLines);
  if (!hookLines.some((line) => line.trim())) warnings.push('no cold open found');
  else if (!hasTiming) warnings.push('cold open has no timing marks, so it is all in the first beat');

  doc.description_draft = doc.description_draft.replace(/^>[ \t]?/gm, '').replace(/\n{3,}/g, '\n\n').trim();

  const titles = parseTitles(titleLines, titleHeading);
  if (!titles.length) warnings.push('no title options found');
  else if (!titles.some((title) => title.is_test_candidate)) warnings.push('no A/B pair could be identified');

  const rows = [...keywords.values()];
  const named = match(
    /(?:lead the title on|anchor (?:the title )?on|primary anchor:?|anchor keyword:|title: lead with)\s*\**["“]([^"”]+)["”]/i
  );
  const anchor =
    (named && keywords.get(named.toLowerCase().replace(/[.,?]$/, ''))) ||
    rows.find((row) => /\b(best|primary) anchor\b/i.test(row.notes ?? ''));
  if (anchor) anchor.is_anchor = true;
  else if (rows.length) warnings.push('no anchor keyword could be identified');

  if (!doc.sections.length) warnings.push('no sections found');
  if (!doc.prepublish.length) warnings.push('no pre-publish checklist found');

  return { source: name, fields, doc, titles, keywords: rows, thumbnails, unmapped, warnings };
}

// "Jun 12, 2026" -> "2026-06-12".
function isoDate(text, fallbackYear) {
  const match = /^([A-Z][a-z]{2})[a-z]*\.?\s+(\d{1,2})(?:,\s*(\d{4}))?$/.exec(text.trim());
  const month = match ? MONTHS.indexOf(match[1].toLowerCase()) + 1 : 0;
  const year = match?.[3] ?? fallbackYear;
  if (!month || !year) return null;
  return `${year}-${String(month).padStart(2, '0')}-${match[2].padStart(2, '0')}`;
}

function trackerRecord(title, status, date, notes, source) {
  const review = section('Review notes');
  review.talking_points = notes.map(point);
  const dated = status === 'live' ? { actual_live_date: date } : { target_post_date: date };
  return {
    source: TRACKER_FILE,
    fields: { working_title: clip(title, LIMITS.title), status, ...dated },
    doc: {
      schema: 1,
      hook_beats: [],
      sections: notes.length ? [review] : [],
      prepublish: [],
      description_draft: '',
      tags: [],
      import_key: `tracker:${date}`,
      import_source: source,
    },
    titles: [],
    keywords: [],
    thumbnails: [],
    unmapped: [],
    warnings: notes.length ? [] : ['no review notes'],
  };
}

// The tracker: one Live record per published video, and one Scheduled record
// for each upload it lists as not yet published.
export function parseTracker(markdown) {
  const records = new Map(); // date -> record
  let group = '';
  const table = [];
  for (const block of blocks(markdown)) {
    if (block.level === 2) group = block.heading.toLowerCase();
    if (block.level === 2 && group.startsWith('baseline')) table.push(...block.lines);
    if (block.level !== 3) continue;
    const entry = /^(.+?)\s+[—–]\s+(.+)$/.exec(block.heading);
    const date = entry && isoDate(entry[1]);
    if (!date) continue;
    const notes = block.lines
      .map((line) => /^[-*]\s+(.*)$/.exec(line.trim())?.[1])
      .filter(Boolean)
      .map(plain);
    const upcoming = group.startsWith('upcoming');
    const title = upcoming ? entry[2].replace(/\s*\(scheduled\)$/i, '') : entry[2];
    const source = `### ${block.heading}\n${block.lines.join('\n')}`.trim();
    const record = trackerRecord(title, upcoming ? 'scheduled' : 'live', date, notes, source);
    if (upcoming) record.warnings.push('listed as upcoming, so check whether it has since been published');
    records.set(date, record);
  }

  // Videos that are only in the baseline table. Its dates have no year.
  const year = [...records.keys()][0]?.slice(0, 4) ?? /\b(20\d\d)\b/.exec(markdown)?.[1];
  let header = null;
  for (const line of table) {
    if (!line.trim().startsWith('|')) continue;
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map(plain);
    if (cells.every((cell) => /^:?-+:?$/.test(cell))) continue;
    if (!header) {
      header = cells;
      continue;
    }
    const date = isoDate(cells[0] ?? '', year);
    if (!date || records.has(date) || !cells[1]) continue;
    const notes = header.slice(2).map((name, i) => `${name}: ${cells[i + 2] ?? ''}`);
    records.set(date, trackerRecord(cells[1], 'live', date, [notes.join(', ')], line.trim()));
  }
  return [...records.values()].sort((a, b) => a.doc.import_key.localeCompare(b.doc.import_key));
}

// files: [{ name, text }]. Back catalogue first, so it sorts ahead of the plans.
export function parseFiles(files) {
  const records = [];
  const skipped = [];
  const tracker = files.find((file) => file.name === TRACKER_FILE);
  if (tracker) records.push(...parseTracker(tracker.text));
  for (const file of [...files].sort((a, b) => a.name.localeCompare(b.name))) {
    if (isPlanFile(file.name)) records.push(parsePlan(file.name, file.text));
    else if (file !== tracker) skipped.push(file.name);
  }
  return { records, skipped, hasTracker: Boolean(tracker) };
}

export function counts(record) {
  const { sections, prepublish, tags, hook_beats } = record.doc;
  const total = (list) => sections.reduce((sum, s) => sum + s[list].length, 0);
  return {
    sections: sections.length,
    shots: total('shots'),
    talking_points: total('talking_points'),
    hook_beats_filled: hook_beats.filter((beat) => beat.script || beat.shot_note).length,
    prepublish: prepublish.length,
    titles: record.titles.length,
    keywords: record.keywords.length,
    thumbnails: record.thumbnails.length,
    tags: tags.length,
  };
}

function client(origin, fetcher) {
  return async (method, path, body) => {
    const res = await fetcher(`${origin}/api/plans${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      // A redirect could leave this machine.
      redirect: 'error',
    });
    const data = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) throw new Error(`${method} /api/plans${path}: ${res.status} ${data?.error ?? ''}`.trim());
    return data;
  };
}

// Works out which records are already in the app: by the mark an earlier import
// left (which survives renaming), otherwise by the same title and live date.
export async function findExisting(records, url, fetcher) {
  const call = client(localOrigin(url), fetcher);
  const plans = await call('GET', '?status=all');
  const keys = new Set();
  for (const plan of plans) {
    const { doc } = await call('GET', `/${encodeURIComponent(plan.id)}`);
    if (doc?.import_key) keys.add(doc.import_key);
  }
  const titleKey = (p) => `${p.working_title.trim().toLowerCase()}|${p.actual_live_date ?? ''}`;
  const titles = new Set(plans.map(titleKey));
  return records.map((record) => {
    if (keys.has(record.doc.import_key)) return 'imported';
    return titles.has(titleKey(record.fields)) ? 'same title' : null;
  });
}

// Creates what is missing. A record that fails part way is deleted again, so a
// re-run retries it.
export async function importRecords(records, url, fetcher) {
  const existing = await findExisting(records, url, fetcher);
  const call = client(localOrigin(url), fetcher);
  const results = [];
  for (const [i, record] of records.entries()) {
    const result = { record, outcome: existing[i] ? `skipped (${existing[i]})` : 'created' };
    results.push(result);
    if (existing[i]) continue;
    let id;
    try {
      const created = await call('POST', '', record.fields);
      id = created.id;
      for (const [position, title] of record.titles.entries()) {
        await call('POST', `/${id}/titles`, { ...title, position: position + 1 });
      }
      for (const keyword of record.keywords) await call('POST', `/${id}/keywords`, keyword);
      for (const thumbnail of record.thumbnails) await call('POST', `/${id}/thumbnails`, thumbnail);
      // Last, because it carries the mark that says this record is complete.
      await call('PUT', `/${id}/doc`, { base_version: created.plan_version, doc: record.doc });
    } catch (err) {
      result.outcome = 'failed';
      result.error = err.message;
      if (id) await call('DELETE', `/${id}`).catch(() => (result.error += ` (record ${id} was left behind)`));
    }
  }
  return results;
}
