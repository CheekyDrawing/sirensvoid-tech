if (process.env.SV_RESTORE_ARCHIVED_RUNTIME !== "1") throw new Error("ARCHIVED_RUNTIME_DISABLED: read the archive README before restoring this integration.");
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { runSupportWorker, readSupportWorkflow, supportWorkflowPath } from './lib/supportWorkflow';
import { prisma } from './lib/prisma';
import { listSupportTickets } from './lib/supportStore';
import { withFileTransaction } from './lib/fileTransaction';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
const exec = promisify(execFile);
async function main() {
  // systemd holds the global worker flock. Any running marker found at startup
  // belongs to an interrupted previous run, never to another active worker.
  for (const ticket of await listSupportTickets()) await withFileTransaction(supportWorkflowPath(ticket.id), async () => {
    const state = await readSupportWorkflow(ticket.id), job = state.erasure;
    if (!job || !['PLANNING','DELETING'].includes(job.status)) return;
    job.status = job.status === 'PLANNING' ? 'BLOCKED' : 'REVIEW_REQUIRED';
    job.note = 'The previous worker was interrupted. Review its outcome before continuing; permanent deletion will not retry automatically.';
    job.updatedAt = new Date().toISOString();
    const file = supportWorkflowPath(ticket.id), temp = file + '.' + crypto.randomUUID() + '.tmp';
    await fs.writeFile(temp, JSON.stringify(state), { mode: 0o600 }); await fs.rename(temp, file);
  });
  await runSupportWorker(async (id, execute) => {
  const { stdout } = await exec(process.execPath, ['--env-file=.env.local', 'node_modules/tsx/dist/cli.mjs',
    './sv-account-erasure.ts', '--ticket', id, ...(execute ? ['--execute'] : [])],
    { cwd: process.cwd(), timeout: 600000, maxBuffer: 1024 * 1024 });
  const rows = stdout.trim().split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
  const result = rows.find(r => r.plan);
  if (!result || (execute && !rows.some(r => r.liveAccountRemoved === true))) throw Error('Worker outcome unconfirmed');
  return result;
  });
}
main().catch(() => { console.error('Support worker needs review'); process.exitCode = 1; }).finally(() => prisma.$disconnect());
