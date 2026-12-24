import { DatabaseSync } from 'node:sqlite';
import { chmodSync, lstatSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { AnalysisRun, CvDocument, Profile } from './domain.ts';
import { AppError, profileSchema } from './domain.ts';

export class WorkspaceDatabase {
  readonly db: DatabaseSync;
  constructor(private readonly dir: string) {
    const path = join(dir, 'workspace.sqlite');
    try { if (lstatSync(path).isSymbolicLink()) throw new Error('Database must not be a symbolic link.'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    this.db = new DatabaseSync(path, { timeout: 5000 });
    chmodSync(path, 0o600);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS documents (id TEXT PRIMARY KEY, filename TEXT NOT NULL, sha256 TEXT NOT NULL, text TEXT NOT NULL, original BLOB NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS profile_versions (id INTEGER PRIMARY KEY, profile_id TEXT NOT NULL, payload TEXT NOT NULL, accepted_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    `);
    // A process restart cannot silently turn an interrupted model call into a successful draft.
    for (const row of this.db.prepare('SELECT id, payload FROM runs').all()) {
      const run = JSON.parse(String(row.payload)) as AnalysisRun;
      if (run.status === 'running') {
        run.status = 'failed'; run.error = 'Analysis was interrupted when the app stopped. You can try again.';
        this.saveRun(run);
      }
    }
  }
  close() { this.db.close(); }
  /** Writes a consistent copy next to the workspace and keeps the three newest. */
  backup(now = new Date()) {
    const dir = join(this.dir, 'backups');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, `workspace-${now.toISOString().replace(/[:.]/g, '-')}.sqlite`);
    this.db.prepare('VACUUM INTO ?').run(path);
    chmodSync(path, 0o600);
    for (const old of readdirSync(dir).filter(name => /^workspace-.*\.sqlite$/.test(name)).sort().slice(0, -3)) unlinkSync(join(dir, old));
    return path;
  }
  getState<T>(key: string): T | undefined {
    const row = this.db.prepare('SELECT value FROM state WHERE key = ?').get(key);
    return row ? JSON.parse(String(row.value)) as T : undefined;
  }
  setState(key: string, value: unknown) {
    this.db.prepare('INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(value));
  }
  document(id?: string): CvDocument | undefined {
    const selected = id ?? this.getState<string>('currentDocument');
    if (!selected) return undefined;
    const row = this.db.prepare('SELECT id, filename, sha256, text, created_at FROM documents WHERE id = ?').get(selected);
    if (!row) return undefined;
    return { id: String(row.id), filename: String(row.filename), sha256: String(row.sha256), text: String(row.text), characters: String(row.text).length, createdAt: String(row.created_at) };
  }
  /** The bytes of an imported file, exactly as the user chose it. */
  original(id: string): Buffer | undefined {
    const row = this.db.prepare('SELECT original FROM documents WHERE id = ?').get(id);
    return row ? Buffer.from(row.original as Uint8Array) : undefined;
  }
  addDocument(doc: CvDocument, original: Buffer) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('INSERT INTO documents VALUES (?, ?, ?, ?, ?, ?)').run(doc.id, doc.filename, doc.sha256, doc.text, original, doc.createdAt);
      this.setState('currentDocument', doc.id);
      this.db.prepare('DELETE FROM state WHERE key = ?').run('draft');
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  draft() { const data = this.getState('draft'); return data ? profileSchema.parse(data) : undefined; }
  accepted() { const data = this.getState('accepted'); return data ? profileSchema.parse(data) : undefined; }
  saveDraft(profile: Profile, expectedRevision?: number) {
    const current = this.draft();
    if (expectedRevision !== undefined && (!current || current.id !== profile.id || current.revision !== expectedRevision)) throw new AppError(409, 'This draft changed in another tab. Reload before saving.');
    this.setState('draft', profileSchema.parse(profile));
  }
  acceptDraft(id: string, revision: number) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const profile = this.draft();
      if (!profile || profile.id !== id || profile.revision !== revision) throw new AppError(409, 'This draft changed. Reload before accepting it.');
      if (profile.facts.some(fact => fact.status === 'pending')) throw new AppError(400, 'Review or exclude every fact before accepting your profile.');
      if (!profile.facts.some(fact => fact.status === 'accepted')) throw new AppError(400, 'Keep at least one verified fact.');
      this.db.prepare('INSERT INTO profile_versions (profile_id, payload, accepted_at) VALUES (?, ?, ?)').run(profile.id, JSON.stringify(profile), new Date().toISOString());
      // The draft is the only source of search tracks; an accepted copy would go stale with the next track edit.
      this.setState('accepted', { ...profile, tracks: [] });
      this.db.exec('COMMIT');
      return profile;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  saveRun(run: AnalysisRun) {
    this.db.prepare('INSERT INTO runs VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(run.id, JSON.stringify(run));
    this.setState('latestRun', run.id);
  }
  analysesThisWeek() {
    const berlinDate = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Europe/Berlin' });
    const parts = new Intl.DateTimeFormat('en', { weekday: 'short', timeZone: 'Europe/Berlin' }).format(new Date());
    const day = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(parts);
    const start = new Date();
    start.setUTCDate(start.getUTCDate() - day);
    const monday = berlinDate.format(start);
    return this.db.prepare("SELECT json_extract(payload, '$.createdAt') AS created_at FROM runs").all()
      .filter(row => berlinDate.format(new Date(String(row.created_at))) >= monday).length;
  }
  latestRun() {
    const id = this.getState<string>('latestRun');
    const row = id ? this.db.prepare('SELECT payload FROM runs WHERE id = ?').get(id) : undefined;
    return row ? JSON.parse(String(row.payload)) as AnalysisRun : undefined;
  }
}
