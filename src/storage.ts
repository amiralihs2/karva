import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink, lstat, chmod } from 'node:fs/promises';
import { resolve, join } from 'node:path';

export const dataDir = () => resolve(process.env.JOB_AGENT_DATA_DIR ?? '.data');

/** Whether a lock's process still exists. EPERM means the pid was reused by another user's process, so it is not Karva. */
export function processAlive(pid: number, kill: (pid: number, signal: number) => unknown = (target, signal) => process.kill(target, signal)) {
  try { kill(pid, 0); return true; }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ESRCH' || code === 'EPERM') return false;
    throw error;
  }
}

export async function prepareDataDir(dir = dataDir()) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const stat = await lstat(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Private data directory must be a real directory.');
  await chmod(dir, 0o700);
  return dir;
}

export async function readJson(name: string, dir = dataDir()): Promise<unknown | undefined> {
  try {
    const path = join(dir, name);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Refusing a non-regular data file.');
    if (process.platform !== 'win32' && (stat.mode & 0o077)) throw new Error('Private data file has overly broad permissions.');
    const text = await readFile(path, 'utf8');
    try { return JSON.parse(text); }
    catch { throw new Error('Local data file is not valid JSON; its contents were not logged.'); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

export async function writeJson(name: string, value: unknown, dir = dataDir()) {
  await prepareDataDir(dir);
  const temporary = join(dir, `.${name}.${randomUUID()}.tmp`);
  const file = await open(temporary, 'wx', 0o600);
  try {
    await file.writeFile(JSON.stringify(value, null, 2) + '\n');
    await file.sync();
    await file.close();
    await rename(temporary, join(dir, name));
  } finally {
    await file.close().catch(() => {});
    await unlink(temporary).catch(() => {});
  }
}

export async function withCredentialLock<T>(operation: () => Promise<T>, dir = dataDir()): Promise<T> {
  await prepareDataDir(dir);
  const path = join(dir, 'credentials.lock');
  let lock;
  try { lock = await open(path, 'wx', 0o600); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error('Another process owns the credential lock. Wait for it to finish; after a crash, verify the old process has stopped before removing .data/credentials.lock.');
    }
    throw error;
  }
  try {
    await lock.writeFile(JSON.stringify({ pid: process.pid }));
    return await operation();
  } finally {
    await lock.close();
    await unlink(path);
  }
}
