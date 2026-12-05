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

const groupRows = await readRows(PATHS.groupsCsv);
const xRows = await readRows(PATHS.xCsv);
const redditRows = await readRows(PATHS.redditCsv);
const blueskyRows = await readRows(PATHS.blueskyCsv); // no longer collected; earlier rows are kept
const linkedinRows = await readRows(PATHS.linkedinCsv);

const combined = [...groupRows, ...xRows, ...redditRows, ...linkedinRows, ...blueskyRows, ...globalRows];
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
      globalRows: globalRows.length,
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
        ...globalRows.slice(0, 4),
      ].map(preview),
    },
    null,
    2,
  ) + '\n',
);

console.log(
  `Combined dataset: ${combined.length} rows (${globalRows.length} global, ${groupRows.length} from Facebook groups, ${xRows.length} from X, ${redditRows.length} from Reddit, ${linkedinRows.length} from LinkedIn, ${blueskyRows.length} earlier Bluesky rows).`,
);
