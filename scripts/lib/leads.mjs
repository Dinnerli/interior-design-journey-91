// Shared helpers for the outreach scripts (email and WhatsApp): which Step 02 rows are leads,
// how to reach them and how to address them.
import { readFile } from 'node:fs/promises';
import { parseCsv } from './csv.mjs';

export const LEADS_CSV = 'public/data/step02_service_posts_labelled.csv';
export const EMAIL_LOG = 'data/outreach/email-log.json';

/** Every qualified lead (is_lead = Yes), one row per post link. */
export async function readLeads() {
  const rows = parseCsv((await readFile(LEADS_CSV, 'utf8')).replace(/^﻿/, ''));
  const seen = new Set();
  return rows.filter((r) => r.is_lead === 'Yes' && !seen.has(r.post_url) && seen.add(r.post_url));
}

/** Email addresses written in a post. */
export const emailsIn = (text) =>
  [...new Set((String(text).match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) ?? []).map((e) => e.replace(/\.+$/, '').toLowerCase()))];

/** "LANDMARK PROPERTY & DEVELOPMENT CONSULTANTS" -> "Landmark Property & Development Consultants". */
export const displayName = (name) => {
  const n = String(name ?? '').trim();
  return n && n === n.toUpperCase() ? n.toLowerCase().replace(/(^|[\s(&/-])(\p{L})/gu, (m, p, c) => p + c.toUpperCase()) : n;
};

const SERVICE_PHRASE = {
  architect: 'an architect',
  'interior designer': 'an interior designer',
  '3D visualisation': '3D visualisation support',
  'drafting/CAD': 'drafting and CAD support',
  'house/building plan': 'house or building plans',
  'ගෘහ නිර්මාණ (architecture)': 'an architect',
  'සැලසුම් (plan)': 'house plans',
};
/** "an architect", "3D visualisation support"... for the first service the post asks for. */
export const servicePhrase = (lead) => SERVICE_PHRASE[String(lead.service).split(',')[0].trim()] ?? 'design support';
