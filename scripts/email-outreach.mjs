// Emails every qualified Step 02 lead whose post includes an email address, from the Design Alchemy
// Gmail account, with the portfolio PDF attached. Runs on GitHub after each successful weekly
// pipeline run (.github/workflows/email-outreach.yml); can also be run locally.
//
// The message is outreach/email.txt (first line "Subject: ..."); it can use {name}, {service},
// {service_title} and {post_url}. The attachment is outreach/Dinnerli-Fernando-Design-Portfolio.pdf.
// Each address is emailed once: data/outreach/email-log.json records what was sent, and the
// WhatsApp summary on the PC reads it to say who was emailed.
//
// Env: GMAIL_USER (the Gmail address), GMAIL_APP_PASSWORD (a Google app password, not the normal
//      password), PIPELINE_RUN_ID (set by the workflow). Without the Gmail secrets nothing is sent.
//      DRY_RUN=1 previews the emails without sending.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { EMAIL_LOG, readLeads, emailsIn, displayName, servicePhrase } from './lib/leads.mjs';

const TEMPLATE = 'outreach/email.txt';
const PORTFOLIO = 'outreach/Dinnerli-Fernando-Design-Portfolio.pdf';
const capitalise = (s) => s.replace(/^(an?|the)\s+/i, '').replace(/^\p{L}/u, (c) => c.toUpperCase());

function compose(template, lead) {
  const fill = (s) =>
    s
      .replaceAll('{name}', displayName(lead.author_name) || 'there')
      .replaceAll('{service_title}', capitalise(servicePhrase(lead)))
      .replaceAll('{service}', servicePhrase(lead))
      .replaceAll('{post_url}', lead.post_url);
  const [first, ...rest] = template.split('\n');
  const subject = first.replace(/^Subject:\s*/i, '').trim();
  const text = rest.join('\n').trim();
  return { subject: fill(subject), text: fill(text) };
}

const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const toHtml = (text) =>
  text
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>').replace(/\n/g, '<br>')}</p>`)
    .join('\n');

async function main() {
  const log = existsSync(EMAIL_LOG) ? JSON.parse(await readFile(EMAIL_LOG, 'utf8')) : { emailed: [] };
  log.emailed ??= [];
  const done = new Set(log.emailed.map((e) => e.email));
  const template = (await readFile(TEMPLATE, 'utf8')).replace(/\r\n/g, '\n');
  const leads = await readLeads();

  const queue = new Map();
  for (const lead of leads) for (const email of emailsIn(lead.text)) if (!done.has(email) && !queue.has(email)) queue.set(email, lead);
  console.log(`${leads.length} qualified leads, ${leads.filter((l) => emailsIn(l.text).length).length} with an email address, ${queue.size} not emailed yet.`);

  const { GMAIL_USER: user, GMAIL_APP_PASSWORD: pass } = process.env;
  const dryRun = process.env.DRY_RUN === '1';
  const run = { at: new Date().toISOString(), pipelineRunId: process.env.PIPELINE_RUN_ID || null, sent: [], failed: [] };

  if (!dryRun && (!user || !pass)) {
    run.status = 'skipped';
    run.message = 'GMAIL_USER and GMAIL_APP_PASSWORD are not set, so no emails were sent.';
    console.log(`::warning::${run.message}`);
  } else {
    const transport = dryRun
      ? null
      : (await import('nodemailer')).default.createTransport({ service: 'gmail', auth: { user, pass: pass.replace(/\s+/g, '') } });
    for (const [email, lead] of queue) {
      const { subject, text } = compose(template, lead);
      if (dryRun) {
        console.log(`\n--- To: ${email}\nSubject: ${subject}\nAttachment: ${PORTFOLIO}\n\n${text}`);
        continue;
      }
      try {
        await transport.sendMail({
          from: `Design Alchemy <${user}>`,
          to: email,
          subject,
          text,
          html: toHtml(text),
          attachments: [{ filename: 'Design Alchemy - Portfolio.pdf', path: PORTFOLIO }],
        });
        const entry = { email, post_url: lead.post_url, name: lead.author_name || '', sentAt: new Date().toISOString() };
        log.emailed.push(entry);
        run.sent.push(email);
        console.log(`Sent to ${email}`);
      } catch (error) {
        run.failed.push({ email, error: String(error.message ?? error) });
        console.log(`::warning::Email to ${email} failed: ${error.message}`);
      }
    }
    run.status = run.failed.length && !run.sent.length ? 'failed' : 'success';
  }

  if (dryRun) {
    console.log('\nDry run - nothing was sent and the log was not changed.');
    return;
  }
  log.lastRun = run;
  await mkdir('data/outreach', { recursive: true });
  await writeFile(EMAIL_LOG, JSON.stringify(log, null, 2) + '\n');
  console.log(`Emails: ${run.sent.length} sent, ${run.failed.length} failed (${run.status}).`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
