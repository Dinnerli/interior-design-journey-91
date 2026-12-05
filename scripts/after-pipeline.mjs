// Runs on this PC every hour (Windows scheduled task "Design Alchemy outreach", see
// scripts/install-outreach-task.ps1). It pulls the latest repository and, once the email workflow
// has finished after a weekly pipeline run, sends the WhatsApp messages and the WhatsApp summary
// (which says who was emailed). Does nothing when there is no new email run, so it is safe to run often.
// If the WhatsApp bridge is not running, it stops and tries again on the next run.
//
// Settings: .outreach/config.json  { "digestTo": "+94...", "messageFile": ".outreach/message.txt" }

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const CONFIG = '.outreach/config.json';
const STATE = '.outreach/after-pipeline.json';
const log = (msg) => console.log(`[${new Date().toISOString()}] ${msg}`);

const config = JSON.parse(await readFile(CONFIG, 'utf8'));
execFileSync('git', ['-c', 'http.sslBackend=schannel', '-c', 'credential.helper=manager', 'pull', '--ff-only', '-q', 'origin', 'main'], { stdio: 'inherit' });

const { EMAIL_LOG } = await import('./lib/leads.mjs');
const emailRun = existsSync(EMAIL_LOG) ? JSON.parse(await readFile(EMAIL_LOG, 'utf8')).lastRun : null;
const state = existsSync(STATE) ? JSON.parse(await readFile(STATE, 'utf8')) : {};
if (!emailRun) {
  log('The email workflow has not run yet - nothing to do.');
  process.exit(0);
}
if (state.lastEmailRunAt && emailRun.at <= state.lastEmailRunAt) {
  log(`Already handled the email run of ${emailRun.at} - nothing to do.`);
  process.exit(0);
}

log(`New email run (${emailRun.at}, ${emailRun.status}): sending WhatsApp messages and the summary.`);
const { runWhatsApp, toWhatsAppNumber } = await import('./whatsapp-outreach.mjs');
const result = await runWhatsApp({ messageFile: config.messageFile, digestTo: toWhatsAppNumber(config.digestTo), send: true });
if (!result.ok) {
  log(result.unreachable ? 'WhatsApp bridge is not running - will try again next time.' : 'WhatsApp sending failed - will try again next time.');
  process.exit(1);
}
await mkdir('.outreach', { recursive: true });
await writeFile(STATE, JSON.stringify({ lastEmailRunAt: emailRun.at, handledAt: new Date().toISOString() }, null, 2) + '\n');
log('Done.');
