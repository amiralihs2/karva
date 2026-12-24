import { execFile, spawn } from 'node:child_process';
import { access, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { AppError, type UpdateStatus } from './domain.ts';

type Run = (command: string, args: string[], options?: { timeout?: number; env?: NodeJS.ProcessEnv }) => Promise<string>;
export type RestartKind = 'server' | 'app';
type Options = { repository: string; branch?: string; appPath?: string; run?: Run; trial?: () => Promise<void>; backup: () => void; restart: (kind: RestartKind) => void };
const exists = (path: string) => access(path).then(() => true, () => false);
const minutes = 60_000;

// A Dock app has a bare PATH, so npm is looked up next to the Node.js that runs Karva. Vite sets NODE_ENV in this
// process when it builds the interface at startup; npm would then skip the build tools the next version needs.
export const environment = () => ({ ...process.env, NODE_ENV: undefined, PATH: [dirname(process.execPath), process.env.PATH, '/usr/bin', '/bin'].filter(Boolean).join(delimiter), GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' });

/** Updates this checkout from GitHub's main branch, and puts the previous version back when any step fails. */
export class Updater {
  private status: UpdateStatus = { state: 'checking', changes: [] };
  private work?: Promise<unknown>;
  private timer?: NodeJS.Timeout;
  private readonly run: Run;
  private readonly branch: string;
  constructor(private readonly options: Options) {
    this.branch = options.branch ?? 'main';
    this.run = options.run ?? ((command, args, extra) => new Promise((resolve, reject) => {
      execFile(command, args, { cwd: options.repository, timeout: extra?.timeout ?? minutes, maxBuffer: 20_000_000, env: { ...environment(), ...extra?.env } },
        (error, stdout, stderr) => error ? reject(Object.assign(error, { stderr })) : resolve(stdout.trim()));
    }));
  }
  snapshot() { return this.status; }
  get installing() { return this.status.state === 'installing' || this.status.state === 'restarting'; }
  /** Checks once now and then daily while Karva runs. */
  start() {
    void this.check();
    this.timer = setInterval(() => { void this.check(); }, 24 * 60 * minutes);
    this.timer.unref();
  }
  async stop() { clearInterval(this.timer); await this.work; }
  check() {
    if (!this.work) this.work = this.inspect().then(status => { this.status = status; }).finally(() => { this.work = undefined; });
    return this.work.then(() => this.status);
  }
  /** Starts installing exactly the commit the user was shown. */
  install(commit: string) {
    if (this.work) throw new AppError(409, 'Karva is already checking or installing an update.');
    if (this.status.state !== 'available' || this.status.latest?.commit !== commit) throw new AppError(409, 'This update changed. Check for updates again.');
    this.work = this.apply(this.status, commit).finally(() => { this.work = undefined; });
  }
  private git(...args: string[]) { return this.run('git', args); }
  private async describe(ref: string) {
    const [commit, date] = (await this.git('log', '-1', '--format=%H%x09%cI', ref)).split('\t');
    return { commit, date };
  }
  private async inspect(): Promise<UpdateStatus> {
    const checkedAt = new Date().toISOString();
    let current: UpdateStatus['current'];
    const blocked = (message: string): UpdateStatus => ({ state: 'blocked', current, changes: [], checkedAt, message });
    try {
      if (await realpath(await this.git('rev-parse', '--show-toplevel')) !== await realpath(this.options.repository)) return blocked('This copy of Karva can’t update itself.');
      current = await this.describe('HEAD');
    } catch { return blocked('This copy of Karva can’t update itself.'); }
    const branch = await this.git('symbolic-ref', '--quiet', '--short', 'HEAD').catch(() => '');
    if (branch !== this.branch) return blocked(`This is a test copy (${branch || 'no branch'}). Updates only work in the main copy.`);
    try { await this.git('fetch', '--quiet', 'origin', `+refs/heads/${this.branch}:refs/remotes/origin/${this.branch}`); }
    catch { return { state: 'failed', current, changes: [], checkedAt, message: 'Karva couldn’t reach GitHub. Check your internet connection and try again.' }; }
    const remote = `refs/remotes/origin/${this.branch}`;
    const [ahead, behind] = (await this.git('rev-list', '--left-right', '--count', `HEAD...${remote}`)).split(/\s+/).map(Number);
    if (!behind) return { state: 'current', current, changes: [], checkedAt };
    if (ahead) return blocked('This copy has changes that aren’t on GitHub yet, so it can’t update by itself.');
    if (await this.git('status', '--porcelain', '--untracked-files=no')) return blocked('Some of Karva’s own files were changed on this computer. Save or undo those changes first.');
    const changes = (await this.git('log', '--no-merges', '--format=%s', '-n', '20', `HEAD..${remote}`)).split('\n').filter(Boolean);
    return { state: 'available', current, latest: await this.describe(remote), changes, checkedAt };
  }
  private async apply(from: UpdateStatus, commit: string) {
    const { repository, appPath } = this.options;
    const previous = from.current!.commit;
    const stage = (step: UpdateStatus['step']) => { this.status = { ...from, state: 'installing', step, message: undefined, detail: undefined }; };
    const held: string[] = [];
    // Finished folders are moved aside, not rebuilt, so undoing needs no network and cannot fail halfway.
    const hold = async (name: string) => {
      const path = join(repository, name);
      await rm(`${path}.previous`, { recursive: true, force: true });
      if (await exists(path)) { await rename(path, `${path}.previous`); held.push(name); }
    };
    let merged = false;
    let marker = '';
    try {
      stage('backup'); this.options.backup();
      stage('download');
      if (await this.git('status', '--porcelain', '--untracked-files=no') || (await this.describe('HEAD')).commit !== previous) throw new Error('The checkout changed.');
      const changed = (await this.git('diff', '--name-only', previous, commit)).split('\n');
      // scripts/recover-update.sh undoes the update from this file if Karva is cut off before finishing.
      marker = join(await this.git('rev-parse', '--absolute-git-dir'), 'karva-update');
      await writeFile(marker, `${previous}\n${process.pid}\n`);
      await this.git('merge', '--ff-only', '--quiet', commit); merged = true;
      if (changed.includes('package-lock.json')) { stage('packages'); await hold('node_modules'); await this.run('npm', ['ci', '--include=dev', '--no-audit', '--no-fund'], { timeout: 10 * minutes }); }
      stage('build'); await hold('dist'); await this.run('npm', ['run', 'build'], { timeout: 3 * minutes });
      stage('trial'); await (this.options.trial ?? (() => this.startOnce()))();
      const appChanged = !!appPath && changed.some(file => file.startsWith('macos/') || file === 'scripts/build-mac-app.sh');
      // The window app is a convenience on top of a working update; an old one still runs the new version.
      const appBuilt = appChanged && await this.run('zsh', ['scripts/build-mac-app.sh'], { timeout: 5 * minutes, env: { KARVA_APP_DIR: dirname(appPath) } }).then(() => true, () => false);
      await rm(marker);
      await Promise.all(held.map(name => rm(join(repository, `${name}.previous`), { recursive: true, force: true })));
      this.status = { ...from, state: 'restarting', step: undefined, message: undefined };
      this.options.restart(appBuilt ? 'app' : 'server');
    } catch (error) {
      const failedAt = this.status.step;
      const detail = String((error as { stderr?: string }).stderr || (error as Error).message).trim().slice(-600);
      const undone = await this.undo(previous, merged, held, marker).then(() => true, () => false);
      this.status = { ...from, state: undone ? 'available' : 'failed', detail, message: undone
        ? `The update didn’t work (${failedAt === 'trial' ? 'the new version didn’t start' : `it stopped while ${{ backup: 'backing up your data', download: 'downloading', packages: 'installing packages', build: 'preparing the new version', trial: '' }[failedAt ?? 'trial']}`}). Your previous version is back and nothing was lost.`
        : 'The update failed and the previous version couldn’t be fully restored. Your data is safe. Ask for help before restarting Karva.' };
    }
  }
  private async undo(previous: string, merged: boolean, held: string[], marker: string) {
    if (merged) await this.git('reset', '--keep', '--quiet', previous);
    for (const name of held) {
      const path = join(this.options.repository, name);
      await rm(path, { recursive: true, force: true });
      await rename(`${path}.previous`, path);
    }
    if (marker) await rm(marker, { force: true });
  }
  /** Runs the new version on an empty workspace; the user's data is never opened by untested code. */
  private async startOnce() {
    const dir = await mkdtemp(join(tmpdir(), 'karva-trial-'));
    try {
      const trial = spawn(process.execPath, ['--import', 'tsx', 'scripts/app.ts', '--production', '--no-open'], {
        cwd: this.options.repository, env: { ...environment(), JOB_AGENT_DATA_DIR: dir, JOB_AGENT_PORT: '0', KARVA_NO_UPDATES: '1' }, stdio: 'ignore' });
      const exited = new Promise<void>(resolve => { trial.once('exit', () => resolve()); trial.once('error', () => resolve()); });
      const deadline = Date.now() + minutes;
      try {
        for (;;) {
          const launch = JSON.parse(await readFile(join(dir, 'workspace-launch.json'), 'utf8').catch(() => '{}')) as { url?: string; origin?: string };
          if (launch.url && launch.origin) {
            const signedIn = await fetch(launch.url, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
            const cookie = signedIn.headers.get('set-cookie')?.split(';')[0] ?? '';
            for (const path of ['/', '/api/workspace']) if (!(await fetch(launch.origin + path, { headers: { cookie }, signal: AbortSignal.timeout(5000) })).ok) throw new Error('The new version did not answer.');
            return;
          }
          if (trial.exitCode !== null || trial.signalCode || Date.now() > deadline) throw new Error('The new version did not start.');
          await new Promise(resolve => setTimeout(resolve, 200));
        }
      } finally { trial.kill('SIGINT'); const force = setTimeout(() => trial.kill('SIGKILL'), 5000); await exited; clearTimeout(force); }
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
}
