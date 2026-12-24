import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkspaceDatabase } from '../src/database.ts';
import { environment, Updater, type RestartKind } from '../src/update.ts';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/** A GitHub stand-in, a developer's copy that publishes versions, and an installed copy that updates. */
async function setup(t: TestContext, options: { trial?: () => Promise<void>; npm?: (installed: string, args: string[]) => Promise<void>; appPath?: string; fail?: (command: string, args: string[]) => boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'karva-update-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [origin, source, installed] = ['origin', 'source', 'installed'].map(name => join(root, name));
  git(root, 'init', '--quiet', '--bare', '--initial-branch=main', origin);
  git(root, 'clone', '--quiet', origin, source); git(source, 'switch', '--quiet', '-c', 'main');
  await writeFile(join(source, '.gitignore'), 'node_modules/\ndist/\n*.previous/\n');
  await mkdir(join(source, 'scripts')); await cp(new URL('../scripts/recover-update.sh', import.meta.url), join(source, 'scripts/recover-update.sh'));
  const publish = async (file: string, text: string, message: string) => { await mkdir(join(source, file, '..'), { recursive: true }); await writeFile(join(source, file), text); git(source, 'add', '-A'); git(source, 'commit', '--quiet', '-m', message); git(source, 'push', '--quiet', 'origin', 'main'); return git(source, 'rev-parse', 'HEAD'); };
  await publish('app.txt', 'one', 'First version');
  git(root, 'clone', '--quiet', origin, installed);
  for (const name of ['node_modules', 'dist']) { await mkdir(join(installed, name)); await writeFile(join(installed, name, 'version'), 'old'); }
  const calls: string[] = []; const restarts: RestartKind[] = []; let backups = 0;
  const updater = new Updater({
    repository: installed, appPath: options.appPath, backup: () => { backups++; }, restart: kind => { restarts.push(kind); },
    trial: options.trial ?? (async () => {}),
    run: async (command, args, extra) => {
      if (options.fail?.(command, args)) throw Object.assign(new Error('offline'), { stderr: 'offline' });
      if (command === 'git') return git(installed, ...args);
      if (command === 'sh') return execFileSync('sh', args, { encoding: 'utf8', env: { ...process.env, ...extra?.env }, stdio: ['ignore', 'pipe', 'ignore'] });
      calls.push([command, ...args].join(' ') + (extra?.env?.KARVA_APP_DIR ? ` → ${extra.env.KARVA_APP_DIR}` : ''));
      if (command !== 'npm') return '';
      if (options.npm) { await options.npm(installed, args); return ''; }
      const folder = args[0] === 'ci' ? 'node_modules' : 'dist';
      await mkdir(join(installed, folder)); await writeFile(join(installed, folder, 'version'), 'new'); return '';
    },
  });
  const finish = async (commit: string) => { updater.install(commit); await updater.stop(); return updater.snapshot(); };
  const read = (file: string) => readFile(join(installed, file), 'utf8');
  return { installed, publish, updater, finish, read, calls, restarts, backups: () => backups, head: () => git(installed, 'rev-parse', 'HEAD') };
}

test('an update is offered with its changes and installs exactly the version shown', async t => {
  const { publish, updater, finish, read, calls, restarts, backups, head, installed } = await setup(t);
  assert.equal((await updater.check()).state, 'current');
  assert.throws(() => updater.install('0'.repeat(40)), /Check for updates again/);
  const second = await publish('app.txt', 'two', 'Second version');
  const status = await updater.check();
  assert.deepEqual([status.state, status.latest?.commit, status.changes], ['available', second, ['Second version']]);
  await publish('app.txt', 'three', 'Published later');
  assert.equal((await finish(second)).state, 'restarting');
  assert.deepEqual([head(), await read('app.txt'), await read('dist/version'), await read('node_modules/version')], [second, 'two', 'new', 'old']);
  assert.deepEqual([calls, restarts, backups()], [['npm run build'], ['server'], 1]);
  assert.deepEqual((await readdir(installed)).filter(name => name.endsWith('.previous')), []);
  await assert.rejects(() => read('.git/karva-update'));
});
test('packages and the Mac app are rebuilt only when they changed', async t => {
  const { publish, updater, finish, read, calls, restarts } = await setup(t, { appPath: '/Users/someone/Applications/Karva.app' });
  await publish('package-lock.json', '{}', 'New packages');
  const commit = await publish('macos/KarvaLauncher.swift', '//', 'New window');
  await updater.check(); await finish(commit);
  assert.deepEqual(calls, ['npm ci --include=dev --no-audit --no-fund', 'npm run build', 'zsh scripts/build-mac-app.sh → /Users/someone/Applications']);
  assert.deepEqual([restarts, await read('node_modules/version')], [['app'], 'new']);
});
for (const [name, options] of [
  ['a version that does not start', { trial: async () => { throw new Error('did not start'); } }],
  ['a failed package install', { npm: async (installed: string, args: string[]) => { await mkdir(join(installed, 'node_modules')); if (args[0] === 'ci') throw new Error('offline'); } }],
] as const) test(`${name} is undone completely and can be retried`, async t => {
  const { publish, updater, finish, read, restarts, head, installed } = await setup(t, options);
  const before = head();
  const commit = await publish('package-lock.json', '{}', 'Broken version'); await updater.check();
  const status = await finish(commit);
  assert.equal(status.state, 'available'); assert.match(status.message!, /previous version is back/); assert.match(status.detail!, /did not start|offline/);
  assert.deepEqual([head(), await read('node_modules/version'), await read('dist/version'), restarts], [before, 'old', 'old', []]);
  assert.deepEqual((await readdir(installed)).filter(file => file.endsWith('.previous') || file === 'package-lock.json'), []);
  await assert.rejects(() => read('.git/karva-update'));
});
test('package installs always include build tools, even after Vite marked this process as production', () => {
  const before = process.env.NODE_ENV; process.env.NODE_ENV = 'production';
  try { assert.equal(environment().NODE_ENV, undefined); assert.ok(environment().PATH.startsWith(join(process.execPath, '..'))); }
  finally { if (before === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = before; }
});
test('local changes, unpublished commits and test branches are never overwritten', async t => {
  const { publish, updater, installed, read } = await setup(t);
  await publish('app.txt', 'two', 'Second version');
  await writeFile(join(installed, 'app.txt'), 'edited by hand');
  assert.match((await updater.check()).message!, /changed on this computer/);
  git(installed, 'commit', '--quiet', '-am', 'Local work');
  assert.match((await updater.check()).message!, /aren’t on GitHub yet/);
  git(installed, 'switch', '--quiet', '-c', 'feat/try');
  const status = await updater.check();
  assert.equal(status.state, 'blocked'); assert.match(status.message!, /test copy \(feat\/try\)/);
  assert.equal(await read('app.txt'), 'edited by hand');
});
test('an update cut off by a power loss is undone at the next start', async t => {
  const { publish, installed, read, head } = await setup(t);
  const before = head(); await publish('app.txt', 'two', 'Second version');
  const recover = () => execFileSync('sh', [join(installed, 'scripts/recover-update.sh')], { encoding: 'utf8' });
  assert.equal(recover(), '');
  git(installed, 'fetch', '--quiet'); git(installed, 'merge', '--quiet', '--ff-only', 'origin/main');
  await rename(join(installed, 'node_modules'), join(installed, 'node_modules.previous')); await mkdir(join(installed, 'node_modules'));
  await writeFile(join(installed, '.git/karva-update'), `${before}\n999999\n${head()}\nmain\n`);
  await writeFile(join(installed, '.git/index.lock'), '');
  assert.match(recover(), /previous version is back/);
  assert.deepEqual([head(), await read('app.txt'), await read('node_modules/version')], [before, 'one', 'old']);
  assert.equal(recover(), '');
});
test('data backups are private, complete and limited to the three newest', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'karva-backup-test-')); t.after(() => rm(dir, { recursive: true }));
  const database = new WorkspaceDatabase(dir); database.setState('note', 'kept');
  let path = ''; for (let day = 1; day <= 5; day++) path = database.backup(new Date(Date.UTC(2026, 0, day)));
  database.close();
  assert.deepEqual((await readdir(join(dir, 'backups'))).map(name => name.slice(10, 20)), ['2026-01-03', '2026-01-04', '2026-01-05']);
  assert.equal((await stat(path)).mode & 0o077, 0);
  await rename(path, join(dir, 'workspace.sqlite')); await rm(join(dir, 'workspace.sqlite-wal'), { force: true }); await rm(join(dir, 'workspace.sqlite-shm'), { force: true });
  const restored = new WorkspaceDatabase(dir); assert.equal(restored.getState('note'), 'kept'); restored.close();
});
test('a download that stops partway restores every touched file and nothing else', async t => {
  let installed = '';
  const setupResult = await setup(t, { fail: (command, args) => {
    if (command !== 'git' || args[0] !== 'merge') return false;
    writeFileSync(join(installed, 'app.txt'), 'half written'); writeFileSync(join(installed, 'added.txt'), 'new'); writeFileSync(join(installed, '.git/index.lock'), '');
    return true;
  } });
  installed = setupResult.installed; const { publish, updater, finish, read, head } = setupResult;
  await writeFile(join(installed, 'my-notes.txt'), 'mine');
  const before = head(); await publish('app.txt', 'two', 'Second'); const commit = await publish('added.txt', 'new', 'Third'); await updater.check();
  assert.equal((await finish(commit)).state, 'available');
  assert.deepEqual([head(), git(installed, 'status', '--porcelain'), await read('app.txt'), await read('my-notes.txt')], [before, '?? my-notes.txt', 'one', 'mine']);
});
test('a file of the user that an update would replace stops the update and is kept', async t => {
  const { publish, updater, finish, read, installed } = await setup(t);
  await writeFile(join(installed, 'added.txt'), 'mine'); const commit = await publish('added.txt', 'theirs', 'Adds a file'); await updater.check();
  const status = await finish(commit);
  assert.deepEqual([status.state, await read('added.txt')], ['available', 'mine']); assert.match(status.detail!, /added.txt already exists/);
});
test('recovery never moves another branch or newer work', async t => {
  const { publish, installed, head } = await setup(t);
  const before = head(); await publish('app.txt', 'two', 'Second'); git(installed, 'fetch', '--quiet'); git(installed, 'merge', '--quiet', '--ff-only', 'origin/main');
  await writeFile(join(installed, '.git/karva-update'), `${before}\n999999\n${head()}\nmain\n`);
  git(installed, 'switch', '--quiet', '-c', 'feat/mine'); await writeFile(join(installed, 'app.txt'), 'my work'); git(installed, 'commit', '--quiet', '-am', 'Mine'); const mine = head();
  const recover = () => execFileSync('sh', [join(installed, 'scripts/recover-update.sh')], { stdio: 'pipe' });
  assert.throws(recover, /another branch/); assert.equal(head(), mine);
  git(installed, 'switch', '--quiet', 'main'); recover(); assert.deepEqual([head(), git(installed, 'rev-parse', 'feat/mine')], [before, mine]);
});
test('losing the connection keeps a known update; a failed undo is never hidden by a later check', async t => {
  let offline = false, stuck = false;
  const { publish, updater, finish } = await setup(t, { fail: (command, args) => (offline && args[0] === 'fetch') || (stuck && command === 'sh'), trial: async () => { throw new Error('did not start'); } });
  offline = true; assert.equal((await updater.check()).state, 'unreachable');
  offline = false; const commit = await publish('app.txt', 'two', 'Second'); await updater.check();
  offline = true; const status = await updater.check(); assert.deepEqual([status.state, status.reachable, status.latest?.commit], ['available', false, commit]);
  stuck = true; assert.equal((await finish(commit)).state, 'failed'); offline = false;
  assert.match((await updater.check()).message!, /Ask for help/);
});
