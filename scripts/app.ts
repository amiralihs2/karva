import { open, readFile, readdir, stat, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createWorkspaceApp } from '../src/server.ts';
import { Updater, type RestartKind } from '../src/update.ts';
import type { WorkspaceService } from '../src/workspace.ts';
import { clearStaleLock, dataDir, prepareDataDir, processAlive, writeJson } from '../src/storage.ts';

process.umask(0o077);
const dir = await prepareDataDir(dataDir());
const lockPath = join(dir, 'workspace.lock');
const openInBrowser = (url: string) => {
  if (process.argv.includes('--no-open')) return;
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'rundll32' : 'xdg-open';
  spawn(command, process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url], { stdio: 'ignore' }).on('error', () => {});
};
/** A pid may have been reused by an unrelated program, which makes a lock stale. */
const runs = (pid: number, command: string) => { try { return process.platform === 'win32' || execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }).includes(command); } catch { return false; } };
try {
  const old = JSON.parse(await readFile(lockPath, 'utf8')) as { pid: number };
  // A second launch reopens the running workspace, waiting for it when it is still starting or building.
  for (let attempt = 0; processAlive(old.pid) && runs(old.pid, 'scripts/app.ts'); attempt++) {
    const launch = JSON.parse(await readFile(join(dir, 'workspace-launch.json'), 'utf8').catch(() => '{}')) as { url?: string; origin?: string; pid?: number };
    const answering = launch.url && launch.origin && launch.pid === old.pid
      && await fetch(launch.origin, { signal: AbortSignal.timeout(1500) }).then(() => true, () => false);
    if (answering) {
      console.log(`Karva is already running: ${launch.url}`);
      openInBrowser(launch.url!);
      process.exit(0);
    }
    if (attempt >= 120) throw new Error('Karva is already open but isn’t answering. Quit it, then try again.');
    await new Promise(done => setTimeout(done, 250));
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
await clearStaleLock(dir, pid => pid !== process.pid && processAlive(pid) && runs(pid, 'node'));
let app: Awaited<ReturnType<typeof createWorkspaceApp>> | undefined;
let closing: Promise<void> | undefined;
// Quitting during an update waits for it: stopping halfway would leave a broken version behind.
const shutdown = () => closing ??= (async () => {
  try { await app?.close(); }
  finally {
    await lock.close();
    const owner = JSON.parse(await readFile(lockPath, 'utf8').catch(() => '{}')) as { pid?: number };
    if (owner.pid === process.pid) await unlink(lockPath).catch(() => {});
  }
})();
let quitting = false;
/** Karva.app restarts its server on 75 and reopens itself on 76. Started from a terminal, Karva replaces itself. */
async function restart(kind: RestartKind) {
  if (quitting) return;
  // Let the interface read the final status first.
  await new Promise(done => setTimeout(done, 1500));
  if (quitting) return;
  await shutdown();
  if (process.env.KARVA_APP_PATH) process.exit(kind === 'app' ? 76 : 75);
  const next = spawn(process.execPath, [...process.execArgv, ...process.argv.slice(1)], { stdio: 'inherit' });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => next.kill(signal));
  next.once('exit', code => process.exit(code ?? 0));
}
try {
  if (production) await ensureBuild();
  const updater = production && !process.env.KARVA_NO_UPDATES ? (service: WorkspaceService) => new Updater({
    repository: process.cwd(), appPath: process.env.KARVA_APP_PATH,
    backup: () => { service.database.backup(); }, restart: kind => { void restart(kind); } }) : undefined;
  app = await createWorkspaceApp({ dir, port: Number(process.env.JOB_AGENT_PORT ?? 4173), dev: !production, updater });
  await writeJson('workspace-launch.json', { url: app.launchUrl, origin: app.origin, pid: process.pid }, dir);
  console.log(`Karva is ready: ${app.launchUrl}`);
  console.log('Your documents and profile stay in this private local workspace. Press Ctrl+C to stop.');
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
    if (closing) return;
    quitting = true;
    if (app?.updater?.installing) console.log('Karva is finishing an update and will quit after it.');
    void shutdown().then(() => process.exit(0));
  });
  openInBrowser(app.launchUrl);
  app.updater?.start();
  app.jobs.start();
} catch (error) { await shutdown(); console.error(error instanceof Error ? error.message : 'Could not start Karva.'); process.exitCode = 1; }
