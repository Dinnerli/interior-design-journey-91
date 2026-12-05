// Used by the weekly workflow when it cannot simply rebase its data commit because another commit
// (an earlier run, or a code change that rebuilt the data) changed the same files in the meantime.
// The workflow resets to the latest main and calls this with a folder holding this run's copies of
// public/data. It merges this run's collected posts into the latest ones (by post_id), keeps this
// run's status files and merges the run history; the derived files (combined dataset, Excel
// workbooks, summaries) are then rebuilt by build-combined.mjs and build-excel.mjs.
//
//   node scripts/merge-collected.mjs <folder with this run's public/data files>

import { readFile, writeFile, copyFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { parseCsv, toCsv } from './lib/csv.mjs';
import { COLUMNS, PATHS } from './lib/schema.mjs';
import { mergeRows } from './lib/rows.mjs';

const saved = process.argv[2];
if (!saved) throw new Error('Usage: node scripts/merge-collected.mjs <folder>');
const from = (file) => path.join(saved, path.basename(file));

for (const file of [PATHS.groupsCsv, PATHS.xCsv, PATHS.redditCsv, PATHS.linkedinCsv, PATHS.blueskyCsv]) {
  if (!existsSync(from(file))) continue;
  const latest = existsSync(file) ? parseCsv(await readFile(file, 'utf8')) : [];
  const { rows, added } = mergeRows(latest, parseCsv(await readFile(from(file), 'utf8')));
  await writeFile(file, toCsv(rows, COLUMNS));
  console.log(`${file}: ${added} posts from this run added to the latest copy (${rows.length} total)`);
}

for (const file of [PATHS.status, PATHS.xStatus, PATHS.redditStatus, PATHS.linkedinStatus]) {
  if (existsSync(from(file))) await copyFile(from(file), file);
}

const RUNS = 'public/data/pipeline-runs.json';
if (existsSync(from(RUNS))) {
  const read = async (f) => (existsSync(f) ? JSON.parse(await readFile(f, 'utf8')) : { runs: [] });
  const [latest, mine] = [await read(RUNS), await read(from(RUNS))];
  const byId = new Map([...(latest.runs ?? []), ...(mine.runs ?? [])].map((r) => [r.id, r]));
  const runs = [...byId.values()].sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt))).slice(0, 200);
  await writeFile(RUNS, JSON.stringify({ ...latest, runs, updatedAt: mine.updatedAt ?? latest.updatedAt }, null, 2) + '\n');
}
