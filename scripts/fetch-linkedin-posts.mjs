// Weekly pipeline, LinkedIn part: finds public LinkedIn posts where someone asks for an
// architectural/construction service, collects them through Bright Data's "LinkedIn posts"
// scraper and merges them into public/data/linkedin_posts.csv with the author's name,
// profile link and (for people) current company and location.
//
// Where the post links come from (data/linkedin-searches.json):
//   - "searches": Google searches limited to linkedin.com/posts, run through a Bright Data
//     SERP API zone. Needs BRIGHTDATA_SERP_ZONE; without it the searches are skipped.
//   - "posts": post links to collect anyway (e.g. ones found by hand).
// Only links not already in the CSV are scraped, so each post is paid for once.
//
// Region: "sri-lanka" when the post, the author's profile location or the author link points
// to Sri Lanka, otherwise "overseas". Overseas posts only count as leads for remote work
// (drafting/CAD and 3D visualisation) - see scripts/lib/service-requests.mjs.
//
// Env: BRIGHTDATA_API_KEY (required; locally Bright_Data_API in .env also works),
//      BRIGHTDATA_SERP_ZONE (optional), MAX_NEW_POSTS (default 40),
//      LINKEDIN_MAX_AGE_DAYS (default 365: older posts are dropped)
// Local import of a saved snapshot instead of scraping:
//   node scripts/fetch-linkedin-posts.mjs --import posts.json [profiles.json]

import { envValue } from './lib/env.mjs';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseCsv, toCsv } from './lib/csv.mjs';
import { COLUMNS, PATHS } from './lib/schema.mjs';
import { mergeRows } from './lib/rows.mjs';

const POSTS_DATASET = 'gd_lyy3tktm25m4avu764'; // LinkedIn posts, collect by URL
const PROFILES_DATASET = 'gd_l1viktl72bvl7bjuj0'; // LinkedIn people profiles, collect by URL
const API = 'https://api.brightdata.com';
const POLL_MS = 15_000;
const TIMEOUT_MS = 30 * 60_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Post or profile link without tracking parameters, on www.linkedin.com. */
export const cleanUrl = (u) =>
  String(u || '')
    .trim()
    .replace(/[?#].*$/, '')
    .replace(/^https?:\/\/[a-z]{2,3}\.linkedin\.com/i, 'https://www.linkedin.com')
    .replace(/\/+$/, '');
// The numeric activity id identifies a post whatever slug its link carries.
const activityId = (u) => String(u).match(/(?:activity|share|ugcPost)[-:](\d{15,})/)?.[1] ?? cleanUrl(u).toLowerCase();

const SRI_LANKA = /\bsri\s*lanka\b|\bsrilanka\b|\bcolombo\b|\bkandy\b|\bgalle\b|\bnegombo\b|\bjaffna\b|\bkurunegala\b|\bmatara\b|\bbattaramulla\b|\bnugegoda\b|\.lk\b/i;

/** "sri-lanka" or "overseas". */
export function regionOf({ text = '', authorUrl = '', location = '', countryCode = '' }) {
  if (String(countryCode).toUpperCase() === 'LK') return 'sri-lanka';
  if (countryCode) return SRI_LANKA.test(text) ? 'sri-lanka' : 'overseas'; // a known foreign author can still post about Sri Lanka
  if (/^https?:\/\/lk\.linkedin\.com/i.test(authorUrl)) return 'sri-lanka';
  return SRI_LANKA.test(`${text}\n${location}`) ? 'sri-lanka' : 'overseas';
}

const decodeHtml = (s) =>
  String(s ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');

/** Turn one Bright Data post record (plus the author's profile, if collected) into a row of the shared schema. */
export function mapPost(record, profile, foundBy, collectedAt) {
  const text = decodeHtml(record.original_post_text ?? record.post_text).trim();
  if (!record.id || !text) return null;
  const authorUrl = cleanUrl(record.use_url);
  const location = profile ? [profile.city, profile.country_code].filter(Boolean).join(', ') : '';
  const headline = record.user_title || (profile ? [profile.current_company_name, profile.city].filter(Boolean).join(' · ') : '');
  const region = regionOf({ text, authorUrl: record.use_url, location, countryCode: profile?.country_code });
  const external = (record.embedded_links ?? []).filter((l) => !/linkedin\.com/i.test(l));
  return {
    source: 'linkedin',
    dataset: `brightdata:${POSTS_DATASET}`,
    post_id: `linkedin:${record.id}`,
    timestamp: record.date_posted ?? '',
    text,
    category: record.account_type ?? '',
    sentiment: '',
    language: '',
    has_link: external.length ? 1 : 0,
    likes: record.num_likes ?? 0,
    comments: record.num_comments ?? 0,
    shares: '',
    is_spam: '',
    group_name: foundBy?.query ? `search: ${foundBy.query}` : 'LinkedIn (post list)',
    group_category: region,
    group_url: '',
    post_url: cleanUrl(record.url),
    collected_at: collectedAt,
    author_name: record.user_name ?? '',
    author_headline: headline,
    author_url: authorUrl,
    region,
  };
}

// ---- Bright Data calls -----------------------------------------------------------------------
function brightData(path, apiKey, init = {}) {
  return fetch(`${API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', ...init.headers },
  });
}

/** Run a "collect by URL" scraper and return its records. */
async function scrape(datasetId, urls, apiKey) {
  if (!urls.length) return [];
  let trigger;
  for (let attempt = 1; attempt <= 4; attempt++) {
    trigger = await brightData(`/datasets/v3/trigger?dataset_id=${datasetId}&include_errors=true`, apiKey, {
      method: 'POST',
      body: JSON.stringify(urls.map((url) => ({ url }))),
    });
    if (trigger.status < 500 || attempt === 4) break;
    await sleep(20_000 * attempt);
  }
  if (!trigger.ok) throw new Error(`Bright Data trigger failed (${trigger.status}): ${await trigger.text()}`);
  const { snapshot_id: id } = await trigger.json();
  console.log(`Triggered ${datasetId} snapshot ${id} for ${urls.length} link(s)`);
  const deadline = Date.now() + TIMEOUT_MS;
  for (;;) {
    if (Date.now() > deadline) throw new Error(`Snapshot ${id} not ready after ${TIMEOUT_MS / 60_000} minutes`);
    await sleep(POLL_MS);
    const progress = await brightData(`/datasets/v3/progress/${id}`, apiKey);
    if (!progress.ok) continue;
    const { status } = await progress.json();
    if (status === 'ready') break;
    if (status === 'failed') throw new Error(`Snapshot ${id} failed`);
  }
  for (let attempt = 0; attempt < 10; attempt++) {
    const res = await brightData(`/datasets/v3/snapshot/${id}?format=json`, apiKey);
    if (res.status === 202) {
      await sleep(POLL_MS);
      continue;
    }
    if (!res.ok) throw new Error(`Snapshot download failed (${res.status}): ${await res.text()}`);
    return (await res.json()).filter((r) => !r.error && !r.error_code);
  }
  throw new Error(`Snapshot ${id} was still being prepared after repeated download attempts`);
}

const POST_LINK = /https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/posts\/[^\s"'<>&\\?#]+/gi;

/** Google search through the SERP API zone; returns LinkedIn post links. */
async function searchPosts(query, zone, apiKey) {
  const q = `site:linkedin.com/posts ${query}`;
  const res = await brightData('/request', apiKey, {
    method: 'POST',
    body: JSON.stringify({ zone, url: `https://www.google.com/search?q=${encodeURIComponent(q)}&num=20&hl=en&brd_json=1`, format: 'raw' }),
  });
  if (!res.ok) throw new Error(`SERP search "${query}" failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  const body = await res.text();
  let links;
  try {
    links = (JSON.parse(body).organic ?? []).map((o) => o.link);
  } catch {
    links = body.match(POST_LINK) ?? []; // HTML answer: pick the links out of the page
  }
  return [...new Set(links.filter((l) => /linkedin\.com\/posts\//i.test(l ?? '')).map(cleanUrl))];
}

const writeStatus = (status) => writeFile(PATHS.linkedinStatus, JSON.stringify(status, null, 2) + '\n');

async function main() {
  const startedAt = new Date().toISOString();
  const config = JSON.parse(await readFile(PATHS.linkedinConfig, 'utf8'));
  const searches = (config.searches ?? []).filter((s) => String(s.query ?? '').trim() && s.enabled !== false);
  const listed = (config.posts ?? []).map(cleanUrl).filter(Boolean);
  const base = { lastRunAt: startedAt, searchesConfigured: searches.length, postsListed: listed.length };
  const existing = existsSync(PATHS.linkedinCsv) ? parseCsv(await readFile(PATHS.linkedinCsv, 'utf8')) : [];
  const maxAgeMs = (Number(process.env.LINKEDIN_MAX_AGE_DAYS) || 365) * 86_400_000;
  const messages = [];

  const importAt = process.argv.indexOf('--import');
  let records;
  let profiles;
  const foundBy = new Map();
  try {
    if (importAt !== -1) {
      records = JSON.parse(await readFile(process.argv[importAt + 1], 'utf8'));
      profiles = process.argv[importAt + 2] ? JSON.parse(await readFile(process.argv[importAt + 2], 'utf8')) : [];
    } else {
      const apiKey = envValue('BRIGHTDATA_API_KEY', 'Bright_Data_API');
      if (!apiKey) {
        const message = 'BRIGHTDATA_API_KEY is not set - LinkedIn posts were not collected.';
        console.log(`::warning::${message}`);
        await writeStatus({ ...base, status: 'skipped', message, newPosts: 0 });
        return;
      }
      const zone = envValue('BRIGHTDATA_SERP_ZONE');
      if (zone) {
        for (const search of searches) {
          try {
            const links = await searchPosts(search.query, zone, apiKey);
            links.forEach((l) => foundBy.has(activityId(l)) || foundBy.set(activityId(l), { url: l, query: search.query }));
            console.log(`"${search.query}": ${links.length} post links`);
          } catch (error) {
            messages.push(String(error.message ?? error));
            console.log(`::warning::${error.message}`);
          }
        }
      } else {
        messages.push('BRIGHTDATA_SERP_ZONE is not set, so only the listed posts were checked (no new searches).');
        console.log(`::warning::${messages.at(-1)}`);
      }
      listed.forEach((l) => foundBy.has(activityId(l)) || foundBy.set(activityId(l), { url: l }));

      const known = new Set(existing.flatMap((r) => [activityId(r.post_url), r.post_id.replace('linkedin:', '')]));
      const todo = [...foundBy.values()].filter((f) => !known.has(activityId(f.url))).slice(0, Number(process.env.MAX_NEW_POSTS) || 40);
      console.log(`${foundBy.size} post links found, ${todo.length} not collected yet`);
      records = await scrape(POSTS_DATASET, todo.map((f) => f.url), apiKey);
      const people = [...new Set(records.filter((r) => r.account_type === 'Person' && r.use_url).map((r) => cleanUrl(r.use_url)))];
      profiles = await scrape(PROFILES_DATASET, people, apiKey).catch((error) => {
        messages.push(`Author profiles not collected: ${error.message}`);
        return [];
      });
    }

    const tooOld = records.filter((r) => Date.now() - new Date(r.date_posted).getTime() > maxAgeMs).length;
    if (tooOld) messages.push(`${tooOld} post(s) older than the age limit were left out.`);
    records = records.filter((r) => Date.now() - new Date(r.date_posted).getTime() <= maxAgeMs);
    const profileByUrl = new Map(profiles.map((p) => [cleanUrl(p.input?.url ?? p.input_url ?? p.url).toLowerCase(), p]));
    const incoming = records
      .map((r) => {
        const found = foundBy.get(activityId(r.input?.url ?? r.url)) ?? foundBy.get(activityId(r.url));
        return mapPost(r, profileByUrl.get(cleanUrl(r.use_url).toLowerCase()), found, startedAt);
      })
      .filter(Boolean);
    const { rows, added } = mergeRows(existing, incoming);
    await writeFile(PATHS.linkedinCsv, toCsv(rows, COLUMNS));
    await writeStatus({
      ...base,
      status: 'success',
      ...(messages.length ? { message: messages.join(' ') } : {}),
      postLinksFound: foundBy.size,
      postsReturned: incoming.length,
      newPosts: added,
      totalPosts: rows.length,
      sriLankaPosts: rows.filter((r) => r.region === 'sri-lanka').length,
    });
    console.log(`Done: ${incoming.length} LinkedIn posts returned, ${added} new, ${rows.length} total.`);
  } catch (error) {
    await writeStatus({ ...base, status: 'failed', message: String(error.message ?? error), newPosts: 0 });
    throw error;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
