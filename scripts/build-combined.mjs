// Rebuilds public/data/combined_dataset.csv (global datasets + weekly Facebook-group, X, Reddit and LinkedIn posts, plus the
// Bluesky posts collected before Bluesky was replaced by LinkedIn)
// and public/data/dataset-summary.json, which the /datasets page reads.
// Does not download anything: it only merges files already in the repo.

import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { parseCsv, toCsv } from './lib/csv.mjs';
import { COLUMNS, PATHS } from './lib/schema.mjs';

const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));
const readRows = async (file) => {
  if (!existsSync(file)) await writeFile(file, toCsv([], COLUMNS));
  return parseCsv(await readFile(file, 'utf8'));
};

const config = await readJson(PATHS.globalConfig);
const globalRows = [];
const datasets = [];

for (const ds of config.datasets ?? []) {
  const file = path.join(PATHS.globalDir, ds.file);
  if (!existsSync(file)) {
    console.log(`::warning::${file} is missing - run the "Refresh global datasets" workflow.`);
    datasets.push({ id: ds.id, license: ds.license ?? '', rows: 0, missing: true });
    continue;
  }
  const raw = parseCsv(await readFile(file, 'utf8'));
  for (const record of raw) {
    const row = { source: 'global', dataset: ds.id };
    for (const [unified, sourceColumn] of Object.entries(ds.columns ?? {})) row[unified] = record[sourceColumn] ?? '';
    globalRows.push(row);
  }
  datasets.push({ id: ds.id, license: ds.license ?? '', rows: raw.length });
}

const raw = {
  groups: await readRows(PATHS.groupsCsv),
  x: await readRows(PATHS.xCsv),
  reddit: await readRows(PATHS.redditCsv),
  linkedin: await readRows(PATHS.linkedinCsv),
  bluesky: await readRows(PATHS.blueskyCsv), // no longer collected; earlier rows are kept
  global: globalRows,
};

// ---- Remove duplicates ------------------------------------------------------------------------
// The same post often appears more than once: shared in several Facebook groups, collected again by
// a later run, or repeated in the global dataset. Posts with the same text (ignoring case, spacing and
// styled characters) are kept once. The copy kept is a collected post rather than a global one, then
// the one collected first, then the one posted first. The per-source CSVs keep every copy.
const dedupeKey = (r) => String(r.text ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const preferred = (a, b) =>
  Number(a.source === 'global') - Number(b.source === 'global') ||
  String(a.collected_at || '9').localeCompare(String(b.collected_at || '9')) ||
  String(a.timestamp || '9').localeCompare(String(b.timestamp || '9'));
const best = new Map();
for (const r of Object.values(raw).flat()) {
  const key = dedupeKey(r) || `${r.source}|${r.post_id}`;
  const current = best.get(key);
  if (!current || preferred(r, current) < 0) best.set(key, r);
}
const kept = new Set(best.values());
const dedupe = (rows) => rows.filter((r) => kept.has(r));
const groupRows = dedupe(raw.groups);
const xRows = dedupe(raw.x);
const redditRows = dedupe(raw.reddit);
const linkedinRows = dedupe(raw.linkedin);
const blueskyRows = dedupe(raw.bluesky);
const uniqueGlobalRows = dedupe(raw.global);
const rawTotal = Object.values(raw).reduce((n, rows) => n + rows.length, 0);
const duplicates = Object.fromEntries(Object.entries(raw).map(([name, rows]) => [name, rows.length - dedupe(rows).length]));

const combined = [...groupRows, ...xRows, ...redditRows, ...linkedinRows, ...blueskyRows, ...uniqueGlobalRows];
await writeFile(PATHS.combinedCsv, toCsv(combined, COLUMNS));

const groupsConfig = await readJson(PATHS.groupsConfig);
const xConfig = await readJson(PATHS.xConfig);
const redditConfig = await readJson(PATHS.redditConfig);
const linkedinConfig = await readJson(PATHS.linkedinConfig);
const countBy = (rows, key) => rows.reduce((m, r) => m.set(r[key], (m.get(r[key]) ?? 0) + 1), new Map());
const redditCounts = countBy(redditRows, 'group_name');
const linkedinCounts = countBy(linkedinRows, 'group_name');
const preview = ({ source, timestamp, text = '', category, sentiment, language, likes, group_name }) => ({
  source,
  timestamp,
  text: text.length > 160 ? text.slice(0, 157) + '...' : text,
  category,
  sentiment,
  language,
  likes,
  group_name,
});

await writeFile(
  PATHS.summary,
  JSON.stringify(
    {
      builtAt: new Date().toISOString(),
      columns: COLUMNS,
      totalRows: combined.length,
      globalRows: uniqueGlobalRows.length,
      rowsBeforeDedupe: rawTotal,
      duplicatesRemoved: rawTotal - combined.length,
      duplicatesBySource: duplicates,
      facebookGroupRows: groupRows.length,
      xRows: xRows.length,
      redditRows: redditRows.length,
      linkedinRows: linkedinRows.length,
      linkedinSriLankaRows: linkedinRows.filter((r) => r.region === 'sri-lanka').length,
      blueskyRows: blueskyRows.length,
      datasets,
      groups: (groupsConfig.groups ?? []).map((g) => ({
        label: g.label ?? g.url,
        category: g.category ?? '',
        enabled: g.enabled !== false,
        rows: groupRows.filter((r) => r.group_url === g.url).length,
      })),
      xProfiles: (xConfig.profiles ?? []).map((p) => {
        const handle = `@${String(p.handle).replace(/^@/, '')}`;
        return {
          label: handle,
          category: p.category ?? '',
          enabled: p.enabled !== false,
          rows: xRows.filter((r) => r.group_name.toLowerCase() === handle.toLowerCase()).length,
        };
      }),
      subreddits: (redditConfig.subreddits ?? []).map((s) => ({
        label: `r/${s.name}`,
        category: s.category ?? '',
        enabled: s.enabled !== false,
        rows: redditCounts.get(`r/${s.name}`) ?? 0,
      })),
      linkedinSearches: [
        ...(linkedinConfig.searches ?? []).map((s) => ({
          label: s.query,
          category: s.focus ?? '',
          enabled: s.enabled !== false,
          rows: linkedinCounts.get(`search: ${s.query}`) ?? 0,
        })),
        { label: 'Listed post links', category: 'posts', enabled: true, rows: linkedinCounts.get('LinkedIn (post list)') ?? 0 },
      ],
      preview: [
        ...groupRows.slice(0, 3),
        ...xRows.slice(0, 3),
        ...redditRows.slice(0, 3),
        ...linkedinRows.slice(0, 3),
        ...uniqueGlobalRows.slice(0, 4),
      ].map(preview),
    },
    null,
    2,
  ) + '\n',
);

console.log(
  `Combined dataset: ${combined.length} rows (${uniqueGlobalRows.length} global, ${groupRows.length} from Facebook groups, ${xRows.length} from X, ${redditRows.length} from Reddit, ${linkedinRows.length} from LinkedIn, ${blueskyRows.length} earlier Bluesky rows) after removing ${rawTotal - combined.length} duplicates.`,
);
