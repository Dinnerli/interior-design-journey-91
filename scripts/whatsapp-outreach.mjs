// WhatsApp follow-up for the Step 02 leads, through the WhatsApp bridge running on this computer
// (whatsapp-mcp's whatsapp-bridge, http://localhost:8080). Runs on the PC only - GitHub cannot
// reach the bridge. scripts/after-pipeline.mjs runs it automatically once the email workflow has
// finished; it can also be run by hand. Two parts, use either or both:
//
//   --message <file>   sends your message to every lead whose post includes a phone number.
//                      The file can use {name} (poster's name, or "there"), {service} and {post_url}.
//   --digest <number>  sends one summary of the new leads to that number (e.g. your own): service,
//                      where, who, when, a short extract, the link, and whether each lead was
//                      emailed (from data/outreach/email-log.json) or messaged on WhatsApp.
//
// It previews by default and sends nothing. Add --send to send:
//   node scripts/whatsapp-outreach.mjs --message .outreach/message.txt --digest +94XXXXXXXXX --send
//
// What was sent is recorded in .outreach/whatsapp-sent.json (not committed: it holds phone numbers).
// Numbers already messaged, and leads already in a summary, are skipped next time.
//
// Env: WHATSAPP_BRIDGE_URL (default http://localhost:8080)

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { EMAIL_LOG, readLeads, emailsIn, displayName } from './lib/leads.mjs';

const LOG = '.outreach/whatsapp-sent.json';
const BRIDGE = (process.env.WHATSAPP_BRIDGE_URL || 'http://localhost:8080').replace(/\/+$/, '');

/** Digits with the country code, as WhatsApp wants them, or null when the country is unknown. */
export function toWhatsAppNumber(number) {
  const s = String(number).trim();
  const digits = s.replace(/\D/g, '');
  if (s.startsWith('+')) return digits;
  if (/^0094\d{9}$/.test(digits)) return digits.slice(2);
  if (/^94\d{9}$/.test(digits)) return digits;
  if (/^0\d{9}$/.test(digits)) return `94${digits.slice(1)}`; // Sri Lankan number written locally
  return null; // e.g. a bare 10-digit number: the country cannot be told
}

const REGION = { 'sri-lanka': 'Sri Lanka', overseas: 'Overseas (remote work)' };
const oneLine = (text, max) => {
  const t = String(text).normalize('NFKC').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
const day = (iso) => String(iso ?? '').slice(0, 10);

/** One WhatsApp message describing the given leads and how each was contacted. */
export function buildDigest(leads, { emailed, whatsapp, emailRun, updates = [] }, date = new Date()) {
  const today = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Asia/Colombo' }).format(date);
  const emailNote = (l) => {
    const addresses = emailsIn(l.text);
    if (!addresses.length) return 'Email: no email address in the post';
    return addresses
      .map((a) => {
        const sent = emailed.get(a);
        if (sent) return `Email: ✅ sent to ${a} on ${day(sent.sentAt)}`;
        const failed = emailRun?.failed?.find((f) => f.email === a);
        if (failed) return `Email: ❌ to ${a} failed (${oneLine(failed.error, 80)})`;
        if (emailRun?.status === 'skipped') return `Email: not sent to ${a} (Gmail is not set up)`;
        return `Email: not sent yet to ${a}`;
      })
      .join('\n');
  };
  const whatsappNote = (l) => {
    if (!l.contact_numbers) return 'WhatsApp: no phone number in the post';
    return l.contact_numbers
      .split(';')
      .map((raw) => {
        const n = toWhatsAppNumber(raw);
        const r = n && whatsapp.get(n);
        if (r?.ok) return `WhatsApp: ✅ message sent to +${n}`;
        if (r) return `WhatsApp: ❌ +${n} - ${oneLine(r.error, 80)}`;
        return `WhatsApp: not sent to ${raw.trim()}`;
      })
      .join('\n');
  };
  const items = leads.map((l, i) =>
    [
      `*${i + 1}. ${l.service.split(',').slice(0, 2).map((x) => x.trim()).join(', ')}*`,
      `Where: ${[REGION[l.region], l.source === 'LinkedIn' ? 'LinkedIn' : l.posted_in || l.source].filter(Boolean).join(' · ')}`,
      l.author_name ? `Posted by: ${displayName(l.author_name)}${l.author_headline ? ` (${l.author_headline})` : ''}` : null,
      l.author_url ? `Profile: ${l.author_url}` : null,
      `Posted: ${day(l.posted_at) || 'unknown'}`,
      `"${oneLine(l.text, 220)}"`,
      `Link: ${l.post_url}`,
      emailNote(l),
      whatsappNote(l),
    ]
      .filter(Boolean)
      .join('\n'),
  );
  const emailedCount = leads.filter((l) => emailsIn(l.text).some((a) => emailed.has(a))).length;
  // Earlier leads (already in a previous summary) that have been emailed since.
  const updateBlock = updates.length
    ? [
        `*Emails sent to earlier leads* (${updates.length})`,
        ...updates.map((u) => `✅ ${u.email} on ${day(u.sentAt)}${u.name ? ` (${displayName(u.name)})` : ''}\n${u.post_url}`),
      ].join('\n\n')
    : null;
  if (!leads.length) return updateBlock;
  return [
    `*New architecture leads* (${leads.length}, ${today})`,
    `Emailed: ${emailedCount} · No email or phone in the post: ${leads.filter((l) => !emailsIn(l.text).length && !l.contact_numbers).length} (reply on the post)`,
    ...items,
    updateBlock,
  ]
    .filter(Boolean)
    .join('\n\n');
}

async function sendViaBridge(recipient, message) {
  try {
    const res = await fetch(`${BRIDGE}/api/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipient, message }),
    });
    return await res.json().catch(() => ({ success: false, message: `HTTP ${res.status}` }));
  } catch (error) {
    return { success: false, unreachable: true, message: `WhatsApp bridge not reachable at ${BRIDGE}: ${error.message}` };
  }
}

/**
 * Message the leads with a phone number, then send the summary. Returns { ok, unreachable }.
 * When the bridge cannot be reached nothing is recorded, so the next run tries again.
 */
export async function runWhatsApp({ messageFile, digestTo, send = false }) {
  const log = existsSync(LOG) ? JSON.parse(await readFile(LOG, 'utf8')) : {};
  log.sent ??= [];
  log.failed ??= [];
  log.digested ??= [];
  log.emailsReported ??= [];
  const saveLog = async () => {
    await mkdir('.outreach', { recursive: true });
    await writeFile(LOG, JSON.stringify(log, null, 2) + '\n');
  };
  const leads = await readLeads();
  const emailLog = existsSync(EMAIL_LOG) ? JSON.parse(await readFile(EMAIL_LOG, 'utf8')) : { emailed: [] };
  const emailed = new Map((emailLog.emailed ?? []).map((e) => [e.email, e]));
  const whatsapp = new Map([
    ...log.failed.map((f) => [f.number, { ok: false, error: f.error }]),
    ...log.sent.map((s) => [s.number, { ok: true }]),
  ]);

  // ---- Leads with a phone number: your message ----
  if (messageFile) {
    const template = (await readFile(messageFile, 'utf8')).trim();
    if (!template) throw new Error(`${messageFile} is empty`);
    const queue = new Map();
    for (const lead of leads.filter((l) => l.contact_numbers)) {
      for (const raw of lead.contact_numbers.split(';').map((n) => n.trim()).filter(Boolean)) {
        const number = toWhatsAppNumber(raw);
        if (number && !whatsapp.has(number) && !queue.has(number)) queue.set(number, lead);
      }
    }
    const fill = (lead) =>
      template
        .replaceAll('{name}', displayName(lead.author_name) || 'there')
        .replaceAll('{service}', lead.service.split(',')[0].trim())
        .replaceAll('{post_url}', lead.post_url);
    console.log(`=== Your message to leads with a phone number: ${queue.size} to send\n`);
    for (const [number, lead] of queue) {
      console.log(`To +${number}  (${lead.author_name || lead.posted_in || lead.source})\n${fill(lead).replace(/^/gm, '  | ')}\n`);
      if (!send) continue;
      const result = await sendViaBridge(number, fill(lead));
      if (result.unreachable) {
        console.log(`  -> ${result.message}`);
        return { ok: false, unreachable: true };
      }
      console.log(`  -> ${result.success ? 'sent' : `FAILED: ${result.message}`}\n`);
      const at = new Date().toISOString();
      if (result.success) log.sent.push({ number, sentAt: at, post_url: lead.post_url, name: lead.author_name });
      else log.failed.push({ number, at, post_url: lead.post_url, error: result.message }); // e.g. not on WhatsApp: not retried
      whatsapp.set(number, result.success ? { ok: true } : { ok: false, error: result.message });
      await saveLog();
    }
  }

  // ---- Summary of the new leads to you ----
  if (digestTo) {
    const done = new Set(log.digested.map((d) => d.post_url));
    const pending = leads.filter((l) => !done.has(l.post_url));
    const pendingUrls = new Set(pending.map((l) => l.post_url));
    const reported = new Set(log.emailsReported);
    // Emails sent to leads that were already in an earlier summary.
    const updates = (emailLog.emailed ?? []).filter((e) => !reported.has(e.email) && !pendingUrls.has(e.post_url));
    console.log(`=== Summary of ${pending.length} new lead(s) and ${updates.length} email update(s), to +${digestTo}\n`);
    if (pending.length || updates.length) {
      const digest = buildDigest(pending, { emailed, whatsapp, emailRun: emailLog.lastRun, updates });
      console.log(digest.replace(/^/gm, '  | ') + '\n');
      if (send) {
        const result = await sendViaBridge(digestTo, digest);
        console.log(`  -> ${result.success ? 'sent' : `FAILED: ${result.message}`}\n`);
        if (!result.success) return { ok: false, unreachable: Boolean(result.unreachable) };
        const sentAt = new Date().toISOString();
        log.digested.push(...pending.map((l) => ({ post_url: l.post_url, to: digestTo, sentAt })));
        log.emailsReported = [...new Set([...log.emailsReported, ...emailed.keys()])];
        await saveLog();
      }
    }
  }
  if (!send) console.log('Preview only - nothing was sent. Add --send to send.');
  return { ok: true };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const arg = (name) => {
    const i = process.argv.indexOf(name);
    return i === -1 ? undefined : process.argv[i + 1];
  };
  const messageFile = arg('--message');
  const digestTo = arg('--digest') ? toWhatsAppNumber(arg('--digest')) : null;
  if (!messageFile && !digestTo) {
    console.error('Usage: node scripts/whatsapp-outreach.mjs [--message <file>] [--digest <+number>] [--send]');
    process.exit(1);
  }
  runWhatsApp({ messageFile, digestTo, send: process.argv.includes('--send') })
    .then((r) => process.exit(r.ok ? 0 : 1))
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}
