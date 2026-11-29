import { open, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createWorkspaceApp } from '../src/server.ts';
import { dataDir, prepareDataDir, writeJson } from '../src/storage.ts';

process.umask(0o077);
const dir = await prepareDataDir(dataDir());
const lockPath = join(dir, 'workspace.lock');
try {
  const old = JSON.parse(await readFile(lockPath, 'utf8')) as { pid: number };
  try { process.kill(old.pid, 0); throw new Error('Karva is already running. Open its existing workspace link.'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
  await unlink(lockPath);
} catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
const lock = await open(lockPath, 'wx', 0o600);
await lock.writeFile(JSON.stringify({ pid: process.pid }));
let app: Awaited<ReturnType<typeof createWorkspaceApp>> | undefined;
async function shutdown() {
  try { await app?.close(); }
  finally { await lock.close(); await unlink(lockPath).catch(() => {}); }
}
try {
  app = await createWorkspaceApp({ dir, port: Number(process.env.JOB_AGENT_PORT ?? 4173), dev: !process.argv.includes('--production') });
  await writeJson('workspace-launch.json', { url: app.launchUrl, origin: app.origin, pid: process.pid }, dir);
  console.log(`Karva is ready: ${app.launchUrl}`);
  console.log('Your documents and profile stay in this private local workspace. Press Ctrl+C to stop.');
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void shutdown().then(() => process.exit(0)); });
  if (!process.argv.includes('--no-open')) {
    const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'rundll32' : 'xdg-open';
    spawn(command, process.platform === 'win32' ? ['url.dll,FileProtocolHandler', app.launchUrl] : [app.launchUrl], { stdio: 'ignore' }).on('error', () => {});
  }
} catch (error) { await shutdown(); console.error(error instanceof Error ? error.message : 'Could not start Karva.'); process.exitCode = 1; }
