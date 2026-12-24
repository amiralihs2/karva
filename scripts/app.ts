import { open, readFile, readdir, stat, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { createWorkspaceApp } from '../src/server.ts';
import { dataDir, prepareDataDir, processAlive, writeJson } from '../src/storage.ts';

process.umask(0o077);
const dir = await prepareDataDir(dataDir());
const lockPath = join(dir, 'workspace.lock');
const openInBrowser = (url: string) => {
  if (process.argv.includes('--no-open')) return;
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'rundll32' : 'xdg-open';
  spawn(command, process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url], { stdio: 'ignore' }).on('error', () => {});
};
try {
  const old = JSON.parse(await readFile(lockPath, 'utf8')) as { pid: number };
  if (processAlive(old.pid)) {
    // A second launch reopens the running workspace. A reused pid whose server does not answer is a stale lock.
    const launch = JSON.parse(await readFile(join(dir, 'workspace-launch.json'), 'utf8').catch(() => '{}')) as { url?: string; origin?: string; pid?: number };
    const answering = launch.url && launch.origin && launch.pid === old.pid
      && await fetch(launch.origin, { signal: AbortSignal.timeout(1500) }).then(() => true, () => false);
    if (answering) {
      console.log(`Karva is already running: ${launch.url}`);
      openInBrowser(launch.url!);
      process.exit(0);
    }
  }
  await unlink(lockPath);
} catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
/** Production serves dist/. Rebuild it when the source is newer, so an updated checkout never shows an old interface. */
async function ensureBuild() {
  const modified = async (path: string) => (await stat(path).catch(() => undefined))?.mtimeMs ?? 0;
  const sources = (await Promise.all(['web', 'src'].map(async root => (await readdir(root, { recursive: true })).map(name => join(root, name))))).flat();
  const newest = Math.max(...await Promise.all([...sources, 'vite.config.ts', 'package-lock.json'].map(modified)));
  if (await modified('dist/index.html') >= newest) return;
  await (await import('vite')).build({ configFile: resolve('vite.config.ts'), logLevel: 'error' });
}
const production = process.argv.includes('--production');
const lock = await open(lockPath, 'wx', 0o600);
await lock.writeFile(JSON.stringify({ pid: process.pid }));
let app: Awaited<ReturnType<typeof createWorkspaceApp>> | undefined;
async function shutdown() {
  try { await app?.close(); }
  finally { await lock.close(); await unlink(lockPath).catch(() => {}); }
}
try {
  if (production) await ensureBuild();
  app = await createWorkspaceApp({ dir, port: Number(process.env.JOB_AGENT_PORT ?? 4173), dev: !production });
  await writeJson('workspace-launch.json', { url: app.launchUrl, origin: app.origin, pid: process.pid }, dir);
  console.log(`Karva is ready: ${app.launchUrl}`);
  console.log('Your documents and profile stay in this private local workspace. Press Ctrl+C to stop.');
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void shutdown().then(() => process.exit(0)); });
  openInBrowser(app.launchUrl);
} catch (error) { await shutdown(); console.error(error instanceof Error ? error.message : 'Could not start Karva.'); process.exitCode = 1; }
