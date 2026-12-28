// Imports markdown vlog plans and Video_Review_Tracker.md into the local app.
//
//   node scripts/import-plans.mjs <folder>            dry run, changes nothing
//   node scripts/import-plans.mjs <folder> --apply    creates the records
//
// --url <address>  the local app (default http://localhost:8787)
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { counts, findExisting, importRecords, localOrigin, parseFiles } from './import-plans-lib.mjs';

function describe(record) {
  const { working_title, status, actual_live_date, target_post_date } = record.fields;
  const date = actual_live_date ?? target_post_date;
  const summary = Object.entries(counts(record))
    .filter(([, count]) => count)
    .map(([name, count]) => `${count} ${name.replaceAll('_', ' ')}`)
    .join(', ');
  const lines = [`- ${working_title} [${status}${date ? ` ${date}` : ''}] from ${record.source}`, `    ${summary}`];
  for (const warning of record.warnings) lines.push(`    note: ${warning}`);
  if (record.unmapped.length) lines.push(`    no field for: ${record.unmapped.join(' | ')}`);
  return lines.join('\n');
}

async function main() {
  const { values, positionals } = parseArgs({
    options: { apply: { type: 'boolean' }, url: { type: 'string', default: 'http://localhost:8787' } },
    allowPositionals: true,
  });
  if (positionals.length !== 1) {
    throw new Error('usage: node scripts/import-plans.mjs <folder> [--apply] [--url http://localhost:8787]');
  }
  const origin = localOrigin(values.url);

  const folder = positionals[0];
  const names = (await readdir(folder)).filter((name) => name.endsWith('.md'));
  const files = await Promise.all(names.map(async (name) => ({ name, text: await readFile(join(folder, name), 'utf8') })));
  const { records, skipped, hasTracker } = parseFiles(files);

  if (skipped.length) console.log(`Not imported (not a vlog plan or the tracker): ${skipped.join(', ')}`);
  if (!hasTracker) console.log('No Video_Review_Tracker.md in this folder.');
  if (!records.length) throw new Error('nothing to import');

  if (values.apply) {
    const results = await importRecords(records, origin, fetch);
    for (const { record, outcome, error } of results) {
      console.log(`${outcome}: ${record.fields.working_title}${error ? ` - ${error}` : ''}`);
    }
    const count = (prefix) => results.filter((r) => r.outcome.startsWith(prefix)).length;
    console.log(`\n${count('created')} created, ${count('skipped')} skipped, ${count('failed')} failed, in ${origin}`);
    if (count('failed')) process.exitCode = 1;
    return;
  }

  // A dry run works without the server; with it, it can also say what exists.
  const existing = await findExisting(records, origin, fetch).catch(() => null);
  console.log(`\nDry run. Would create in ${origin}:\n`);
  records.forEach((record, i) => {
    console.log(describe(record));
    if (existing?.[i]) console.log(`    SKIP: already there (${existing[i]})`);
  });
  const fresh = existing ? existing.filter((found) => !found).length : records.length;
  console.log(`\n${records.length} records found, ${fresh} to create.`);
  if (!existing) console.log(`Could not reach ${origin}, so existing records were not checked.`);
  console.log('Text under "no field for" is kept with the plan but no screen shows it.');
  console.log('Nothing was changed. Add --apply to import.');
}

main().catch((err) => {
  console.error(err.message === 'fetch failed' ? 'Could not reach the app. Is `npm run dev` running?' : err.message);
  process.exitCode = 1;
});
