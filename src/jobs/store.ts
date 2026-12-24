import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { AppError } from '../domain.ts';
import type { PageCache } from './feeds/types.ts';
import {
  boardProviders, defaultSettings, languages, matchOutputSchema, promptInputSchema, promptKinds, settingsSchema, slugPattern, stages, writerOutputSchema,
  type Company, type Draft, type Job, type JobSettings, type Lead, type Posting, type PromptKind, type SearchRun, type WritingPrompt,
} from './types.ts';

const webUrl = z.string().max(2000).regex(/^https?:\/\//i);
const jobSchema: z.ZodType<Job> = z.object({
  id: z.uuid(), key: z.string(), source: z.string(), sourceId: z.string(), url: z.union([webUrl, z.literal('')]), title: z.string(), company: z.string(), location: z.string(), remote: z.boolean(),
  description: z.string(), postedAt: z.string().optional(), foundAt: z.string(), lastSeenAt: z.string(), companyId: z.string().optional(), closesAt: z.string().optional(),
  alsoOn: z.array(z.object({ source: z.string(), url: webUrl })), trackIds: z.array(z.string()), relevance: z.number(),
  match: matchOutputSchema.omit({ jobId: true }).extend({ score: z.number(), verdict: z.enum(['apply', 'maybe', 'skip']), profileKey: z.string(), model: z.string(), at: z.string(), dropped: z.number().optional(),
    // Checks from before Karva asked for keywords stay valid without them.
    keywords: matchOutputSchema.shape.keywords.optional() }).optional(),
  matchError: z.string().optional(), ownText: z.boolean().optional(), stage: z.enum(stages), notes: z.string(), nextAction: z.string(), nextActionAt: z.string().optional(), appliedAt: z.string().optional(),
  history: z.array(z.object({ at: z.string(), message: z.string() })),
});
const promptRef = z.object({ id: z.string(), name: z.string() });
const letter = writerOutputSchema.shape.letter;
const draftSchema: z.ZodType<Draft> = z.object({
  id: z.uuid(), jobId: z.uuid(), revision: z.number().int().nonnegative(), createdAt: z.string(), updatedAt: z.string(), language: z.enum(languages), model: z.string(), documentId: z.string(), profileKey: z.string(),
  prompts: z.object({ cv: promptRef, letter: promptRef }),
  cvEdits: z.array(writerOutputSchema.shape.cvEdits.element.extend({ original: z.string() })),
  // The writer must return at least two paragraphs, but the user may shorten the letter to one.
  letter: letter.extend({ paragraphs: z.array(letter.shape.paragraphs.element).min(1) }), missing: z.array(z.string()),
  issues: z.array(z.object({ where: z.string(), quote: z.string(), problem: z.string(), by: z.enum(['code', 'checker']) })),
  uncheckedByAi: z.boolean().optional(), uncheckedReason: z.string().optional(), checkerModel: z.string().optional(), approvedAt: z.string().optional(), submittedAt: z.string().optional(),
  sender: z.object({ name: z.string(), contact: z.array(z.string()) }).optional(),
});
const companySchema: z.ZodType<Company> = z.object({
  id: z.uuid(), name: z.string(), provider: z.enum([...boardProviders, 'feed']), slug: z.string().regex(slugPattern), origin: z.enum(['starter', 'scout', 'user']), group: z.enum(['company', 'research', 'health', 'platform']).optional(),
  enabled: z.boolean(), checkedAt: z.string().optional(), openJobs: z.number().optional(), error: z.string().optional(), pausedUntil: z.string().optional(), checkedFor: z.string().optional(), retry: z.boolean().optional(), partial: z.boolean().optional(),
});
const leadSchema: z.ZodType<Lead> = z.object({
  id: z.uuid(), kind: z.enum(['company', 'post']), title: z.string(), company: z.string(), url: webUrl, location: z.string(), reason: z.string(), foundAt: z.string(),
  status: z.enum(['new', 'followed', 'dismissed']), board: z.object({ provider: z.enum(boardProviders), slug: z.string().regex(slugPattern), openJobs: z.number() }).optional(), seenInSearch: z.boolean(),
});
const runSchema: z.ZodType<SearchRun> = z.object({
  id: z.string(), status: z.enum(['running', 'completed', 'failed', 'cancelled']), trigger: z.enum(['user', 'schedule']), step: z.enum(['collect', 'filter', 'scout', 'match', 'write']),
  startedAt: z.string(), finishedAt: z.string().optional(), sources: z.array(z.object({ source: z.string(), status: z.enum(['ok', 'failed']), fetched: z.number(), kept: z.number(), error: z.string().optional() })),
  found: z.number(), added: z.number(), matched: z.number(), drafted: z.number(), leads: z.number(), notes: z.array(z.string()), error: z.string().optional(), aiStopped: z.string().optional(),
});
const pageSchema: z.ZodType<Posting> = z.object({
  source: z.string(), sourceId: z.string(), url: webUrl, title: z.string(), company: z.string(), location: z.string(), remote: z.boolean(), description: z.string(), postedAt: z.string().optional(), companyId: z.string().optional(), closesAt: z.string().optional(),
});
const storedPrompts = z.object({ custom: z.array(promptInputSchema.extend({ id: z.uuid() })), defaults: z.partialRecord(z.enum(promptKinds), z.string()) });
const usageSchema = z.object({ day: z.string(), matches: z.number(), drafts: z.number(), scouted: z.boolean(), scoutFailed: z.boolean().optional() });
export type Usage = z.infer<typeof usageSchema>;

const tables = ['jobs', 'drafts', 'companies', 'leads'] as const;
/** One JSON row per record. Karva is the only process using the file, so parsed rows stay in memory; treat them as read-only. */
class Table<T extends { id: string }> {
  private readonly rows = new Map<string, T>();
  constructor(private readonly db: DatabaseSync, private readonly name: typeof tables[number], private readonly schema: z.ZodType<T>) { this.load(); }
  load() {
    this.rows.clear();
    for (const row of this.db.prepare(`SELECT payload FROM ${this.name} ORDER BY rowid`).all()) {
      // One unreadable row must not lock the user out of all the others; it stays in the file.
      let payload: unknown; try { payload = JSON.parse(String(row.payload)); } catch { continue; }
      const parsed = this.schema.safeParse(payload);
      if (parsed.success) this.rows.set(parsed.data.id, parsed.data);
    }
  }
  get(id: string) { return this.rows.get(id); }
  all() { return [...this.rows.values()]; }
  save(value: T) {
    const row = this.schema.parse(value);
    this.db.prepare(`INSERT INTO ${this.name} (id, payload) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload`).run(row.id, JSON.stringify(row));
    this.rows.set(row.id, row);
    return row;
  }
  delete(id: string) { this.db.prepare(`DELETE FROM ${this.name} WHERE id = ?`).run(id); this.rows.delete(id); }
}

const day = 86_400_000;
export class JobStore {
  readonly companies: Table<Company>;
  readonly leads: Table<Lead>;
  private readonly jobTable: Table<Job>;
  private readonly draftTable: Table<Draft>;
  /** Finds a posting again, by its place in a source or by its title, company and location. */
  private readonly index = new Map<string, string>();
  constructor(private readonly db: DatabaseSync) {
    // New tables only: an older Karva must still open this file when an update is undone.
    for (const name of tables) db.exec(`CREATE TABLE IF NOT EXISTS ${name} (id TEXT PRIMARY KEY, payload TEXT NOT NULL)`);
    db.exec('CREATE TABLE IF NOT EXISTS job_pages (url TEXT PRIMARY KEY, version TEXT NOT NULL, payload TEXT NOT NULL, used_at TEXT NOT NULL)');
    this.jobTable = new Table(db, 'jobs', jobSchema);
    this.draftTable = new Table(db, 'drafts', draftSchema);
    this.companies = new Table(db, 'companies', companySchema);
    this.leads = new Table(db, 'leads', leadSchema);
    for (const job of this.jobTable.all()) this.remember(job);
    const run = this.lastRun();
    if (run?.status === 'running') this.saveRun({ ...run, status: 'failed', finishedAt: new Date().toISOString(), error: 'The search stopped because Karva was closed. Start it again.' });
  }
  /** Hundreds of small writes in one go; also keeps them together when one fails. */
  transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = work(); this.db.exec('COMMIT'); return result; }
    catch (error) {
      this.db.exec('ROLLBACK');
      for (const table of [this.jobTable, this.draftTable, this.companies, this.leads]) table.load();
      this.index.clear(); for (const job of this.jobTable.all()) this.remember(job);
      throw error;
    }
  }
  /** Job pages opened before, so a site is asked only once for each version. A page nobody asked for in 90 days is forgotten, see prune. */
  pages(now: Date): PageCache {
    const at = now.toISOString(), touched = new Date(now.getTime() - day).toISOString();
    return {
      get: (url, version) => {
        const row = this.db.prepare('SELECT payload, used_at FROM job_pages WHERE url = ? AND version = ?').get(url, version);
        if (!row) return undefined;
        let payload: unknown; try { payload = JSON.parse(String(row.payload)); } catch { return undefined; }
        const page = pageSchema.nullable().safeParse(payload);
        if (page.success && String(row.used_at) < touched) this.db.prepare('UPDATE job_pages SET used_at = ? WHERE url = ?').run(at, url);
        return page.data;
      },
      set: (url, version, posting) => { this.db.prepare('INSERT INTO job_pages (url, version, payload, used_at) VALUES (?, ?, ?, ?) ON CONFLICT(url) DO UPDATE SET version=excluded.version, payload=excluded.payload, used_at=excluded.used_at').run(url, version, JSON.stringify(posting), at); },
    };
  }
  private state<T>(key: string, schema: z.ZodType<T>): T | undefined {
    const row = this.db.prepare('SELECT value FROM state WHERE key = ?').get(key);
    if (!row) return undefined;
    try { return schema.safeParse(JSON.parse(String(row.value))).data; } catch { return undefined; }
  }
  private setState(key: string, value: unknown) {
    this.db.prepare('INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(value));
  }

  private remember(job: Job) { this.index.set(`key|${job.key}`, job.id); this.index.set(`id|${job.source}|${job.sourceId}`, job.id); }
  jobs() { return this.jobTable.all(); }
  job(id: string) { return this.jobTable.get(id); }
  findJob(posting: { key: string; source: string; sourceId: string }) {
    const id = this.index.get(`id|${posting.source}|${posting.sourceId}`) ?? this.index.get(`key|${posting.key}`);
    return id ? this.jobTable.get(id) : undefined;
  }
  saveJob(job: Job) { const saved = this.jobTable.save(job); this.remember(saved); return saved; }
  /** Forgets postings nobody touched and no source has shown for 60 days. A dismissed posting that is still online keeps being seen, so it stays known. */
  prune(now: Date) {
    const before = (days: number) => new Date(now.getTime() - days * day).toISOString();
    this.db.prepare('DELETE FROM job_pages WHERE used_at < ?').run(before(90));
    const withDraft = new Set(this.draftTable.all().map(draft => draft.jobId));
    for (const job of this.jobTable.all()) {
      if (!['new', 'dismissed'].includes(job.stage) || job.notes || job.nextAction || withDraft.has(job.id) || job.lastSeenAt >= before(60)) continue;
      this.jobTable.delete(job.id);
      for (const [key, id] of this.index) if (id === job.id) this.index.delete(key);
    }
    // Dismissed leads are kept longer, because the scout must not suggest them again.
    for (const lead of this.leads.all()) if (lead.status !== 'followed' && lead.foundAt < before(lead.status === 'new' ? 60 : 365)) this.leads.delete(lead.id);
  }

  draft(id: string) { return this.draftTable.get(id); }
  /** Newest version first. */
  drafts(jobId: string) { return this.latestFirst().filter(draft => draft.jobId === jobId); }
  /** The current version of every job's documents. */
  currentDrafts() {
    const current = new Map<string, Draft>();
    for (const draft of this.latestFirst()) if (!current.has(draft.jobId)) current.set(draft.jobId, draft);
    return current;
  }
  // Rows load and insert in creation order, which also decides between two versions of the same millisecond.
  private latestFirst() { return this.draftTable.all().reverse().sort((a, b) => b.createdAt.localeCompare(a.createdAt)); }
  saveDraft(draft: Draft) {
    const stored = this.draftTable.get(draft.id);
    if (stored?.approvedAt) {
      // An approved version only ever gains the note that it was submitted.
      const { submittedAt, ...rest } = draft, { submittedAt: before, ...old } = stored;
      if (before || !submittedAt || JSON.stringify(draftSchema.parse(rest)) !== JSON.stringify(old)) throw new AppError(409, 'This version is approved and cannot change.');
    }
    return this.draftTable.save(draft);
  }

  settings(): JobSettings { return this.state('jobSettings', settingsSchema) ?? defaultSettings; }
  saveSettings(settings: JobSettings) { this.setState('jobSettings', settingsSchema.parse(settings)); }
  /** When Jooble last answered; its free plan allows only 100 requests a day. */
  joobleAt() { return this.state('joobleAt', z.string()); }
  saveJoobleAt(at: string) { this.setState('joobleAt', at); }
  lastRun() { return this.state('jobRun', runSchema); }
  saveRun(run: SearchRun) { this.setState('jobRun', runSchema.parse(run)); }
  usage(today: string): Usage { const usage = this.state('jobUsage', usageSchema); return usage?.day === today ? usage : { day: today, matches: 0, drafts: 0, scouted: false }; }
  saveUsage(usage: Usage) { this.setState('jobUsage', usage); }
  /** Starter companies already offered once, so a removed one never returns. */
  knownStarters() { return this.state('jobStarters', z.array(z.string())) ?? []; }
  saveKnownStarters(keys: string[]) { this.setState('jobStarters', keys); }
  prompts() { return this.state('jobPrompts', storedPrompts) ?? { custom: [], defaults: {} }; }
  savePrompts(custom: Pick<WritingPrompt, 'id' | 'kind' | 'name' | 'text'>[], defaults: Partial<Record<PromptKind, string>>) { this.setState('jobPrompts', { custom: custom.map(({ id, kind, name, text }) => ({ id, kind, name, text })), defaults }); }
}
