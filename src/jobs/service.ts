import { randomUUID } from 'node:crypto';
import { setImmediate as breathe } from 'node:timers/promises';
import { z } from 'zod';
import { createAsk, safeAiError, type Ask } from '../ai.ts';
import { AppError, type Fact, type Profile, type SearchTrack } from '../domain.ts';
import { cleanValue } from '../facts.ts';
import { loadCredentials } from '../siwc.ts';
import type { WorkspaceService } from '../workspace.ts';
import { fetchBoard, parseBoardUrl } from './boards.ts';
import { checkDraft } from './claims.ts';
import { applyCvEdits, cvParagraphs, letterDocx } from './docx.ts';
import { jobKey, relevance } from './filter.ts';
import { matchJobs, profileKey } from './match.ts';
import { builtinPrompts } from './prompts.ts';
import { runScout } from './scout.ts';
import { collect } from './sources.ts';
import { starterCompanies } from './starter-companies.ts';
import { JobStore } from './store.ts';
import {
  draftPatchSchema, languages, promptInputSchema, promptKinds, settingsSchema, stages,
  type Company, type CvEdit, type Draft, type DraftIssue, type Job, type JobDetail, type JobEvent, type JobSettings, type JobsSnapshot, type JobSummary, type Language,
  type Lead, type PipelineStep, type Posting, type PromptKind, type SearchRun, type Stage, type WritingPrompt,
} from './types.ts';
import { writeDraft } from './writer.ts';

const minute = 60_000, hour = 60 * minute;
const webAddress = /^https?:\/\/[^\s]+$/i;
const stageNames: Record<Stage, string> = { new: 'New', saved: 'Saved', preparing: 'Preparing', applied: 'Applied', interview: 'Interview', offer: 'Offer', rejected: 'Rejected', withdrawn: 'Withdrawn', dismissed: 'Dismissed' };
const berlinDay = (date: Date) => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Europe/Berlin' }).format(date);
const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value);

const pastedSchema = z.object({
  title: z.string().trim().min(1).max(200), company: z.string().trim().min(1).max(120), location: z.string().trim().max(200),
  url: z.string().trim().max(2000).refine(value => !value || (webAddress.test(value) && URL.canParse(value))), description: z.string().trim().min(80).max(30_000),
});
const jobPatchSchema = z.object({ stage: z.enum(stages), notes: z.string().trim().max(5000), nextAction: z.string().trim().max(300), nextActionAt: z.string().refine(value => !value || isDate(value)) }).partial();
const settingsPatchSchema = settingsSchema.partial().extend({ sources: settingsSchema.shape.sources.partial().optional() });
const draftRequestSchema = z.object({ cvPromptId: z.string().max(60), letterPromptId: z.string().max(60), language: z.enum(languages) }).partial();

/** Ends when the signal or the time limit says so, even if the work itself ignores both: nothing may hold up quitting or an update. */
async function bounded<T>(signal: AbortSignal, limit: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const timeout = new AbortController(), both = AbortSignal.any([signal, timeout.signal]);
  const timer = setTimeout(() => timeout.abort(new Error('This took too long.')), limit);
  try {
    both.throwIfAborted();
    return await Promise.race([work(both), new Promise<never>((_, reject) => both.addEventListener('abort', () => reject(both.reason), { once: true }))]);
  } finally { clearTimeout(timer); }
}
/** One record outside the agreed limits must not cost the user the rest of a search. */
function skipInvalid(save: () => void) {
  try { save(); return true; } catch (error) { if (error instanceof z.ZodError) return false; throw error; }
}
const statusOf = (error: unknown) => (error instanceof Error ? error.message : '').match(/HTTP (\d{3})/)?.[1];
const limitReached = (error: unknown) => statusOf(error) === '429' || /\((?:rate|usage)_limit\w*\)/.test(error instanceof Error ? error.message : '');
const aiProblem = (error: unknown) => error instanceof AppError ? error.message : safeAiError(limitReached(error) ? new Error('HTTP 429') : error);

/** File names must survive every system; the readable name travels beside a plain one. */
export function attachment(parts: string[]) {
  const name = `${parts.map(part => part.normalize('NFC').replace(/[\p{Cc}\p{Cf}\\/:*?"<>|]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)).filter(Boolean).join(' - ')}.docx`;
  const german: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue', ß: 'ss' };
  const ascii = name.replace(/[äöüÄÖÜß]/g, letter => german[letter]).normalize('NFKD').replace(/[^\x20-\x7e]|[%;]/g, '').replace(/^[\s.-]+/, '').replace(/\s+/g, ' ');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, letter => `%${letter.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

/** The name and the ways to reach the user, only from identity facts they accepted. */
export function senderDetails(facts: Fact[]) {
  const entries = facts.filter(fact => fact.category === 'identity').flatMap(fact => fact.fields?.length ? fact.fields : [{ label: fact.label, value: fact.value }]).map(({ label, value }) => ({ label, value: cleanValue(value) }));
  const isName = (entry: { label: string }) => /\bname\b/i.test(entry.label) && !/user|company|file/i.test(entry.label);
  const name = entries.find(isName)?.value ?? entries.find(entry => /^\p{Lu}[\p{L}'’.-]+(?: \p{L}[\p{L}'’.-]*){1,4}$/u.test(entry.value) && !/location|address|city|nation|citizen|ort\b/i.test(entry.label))?.value ?? '';
  // Nationality, birth date or a work permit do not belong in a letter head, so only contact details pass.
  const contact = entries.filter(entry => entry.value !== name && !isName(entry) && (/mail|phone|mobile|telefon|handy|address|adresse|location|residence|wohnort|city|linkedin|github|website|portfolio|contact|kontakt/i.test(entry.label) || /^\S+@\S+\.\S+$|^\+?[\d\s()/-]{7,}$|^https?:\/\//.test(entry.value)));
  return { name, contact: [...new Set(contact.map(entry => entry.value))] };
}

type Ai = { ask: Ask; model: string };
type Scope = { profile: Profile; facts: Fact[]; key: string; tracks: SearchTrack[] };
type ActiveRun = { state: SearchRun; controller: AbortController; done: Promise<void> };
export type JobServiceOptions = { ask?: (model: string) => Ask; fetch?: typeof fetch; now?: () => Date; adzuna?: { appId: string; appKey: string } };

/** Finds, compares and prepares jobs. One search runs at a time; work the user asks for on a single job runs beside it, one after another. */
export class JobService {
  readonly store: JobStore;
  /** True while an update is being installed: nothing new may start then. */
  updating = () => false;
  private active?: ActiveRun;
  private readonly working = new Map<string, 'matching' | 'writing'>();
  private tasks: Promise<void> = Promise.resolve();
  private pending = 0;
  private readonly closing = new AbortController();
  private timers: NodeJS.Timeout[] = [];
  private startedAt?: number;
  /** Jobs whose documents failed in an automatic search; tried again only on request or after a restart. */
  private readonly unwritable = new Set<string>();
  constructor(private readonly workspace: WorkspaceService, private readonly options: JobServiceOptions = {}) {
    this.store = new JobStore(workspace.database.db);
    this.addStarters();
    workspace.makeRoom = () => this.makeRoom();
  }
  private now() { return this.options.now?.() ?? new Date(); }
  private stamp() { return this.now().toISOString(); }
  private addStarters() {
    const known = new Set(this.store.knownStarters());
    const missing = starterCompanies.filter(({ provider, slug }) => !known.has(`${provider}:${slug}`));
    if (!missing.length) return;
    this.store.transaction(() => {
      for (const { name, provider, slug } of missing) if (!this.findCompany(provider, slug)) this.store.companies.save({ id: randomUUID(), name, provider, slug, origin: 'starter', enabled: true });
      this.store.saveKnownStarters([...known, ...missing.map(({ provider, slug }) => `${provider}:${slug}`)]);
    });
  }
  private findCompany(provider: string, slug: string) { return this.store.companies.all().find(company => company.provider === provider && company.slug.toLowerCase() === slug.toLowerCase()); }

  private facts() { return this.workspace.database.accepted()?.facts.filter(fact => fact.status === 'accepted') ?? []; }
  private scope(): Scope | string {
    const profile = this.workspace.database.accepted();
    if (!profile) return 'Accept your profile first. Karva compares jobs only with facts you checked.';
    const tracks = this.workspace.database.draft()?.tracks.filter(track => track.enabled && track.approved) ?? [];
    if (!tracks.length) return 'Approve at least one search track first, so Karva knows which jobs to look for.';
    const facts = this.facts();
    return { profile, facts, key: profileKey(facts), tracks };
  }
  private async connect(): Promise<Ai | undefined> {
    const credentials = await loadCredentials(this.workspace.dir);
    if (!credentials?.model) return undefined;
    const ask = (this.options.ask ?? (model => createAsk(model, this.workspace.store)))(credentials.model);
    return { model: credentials.model, ask: options => bounded(options.signal, options.webSearch ? 4 * minute : 3 * minute, signal => ask({ ...options, signal })) };
  }

  // Schedule

  /** Starts the hourly search. Only the launcher calls this, so tests and trial starts never reach the network. */
  start() {
    if (this.startedAt !== undefined) return;
    this.startedAt = this.now().getTime();
    // A short clock check instead of an hourly timer: it catches up by itself after the computer slept.
    this.timers = [setTimeout(() => void this.tick(), 20_000), setInterval(() => void this.tick(), minute)];
    for (const timer of this.timers) timer.unref();
  }
  private nextSearch() {
    const last = this.store.lastRun();
    return Math.max(last ? Date.parse(last.startedAt) + hour : 0, (this.startedAt ?? 0) + 20_000);
  }
  /** Starts a scheduled search when one is due and nothing else is going on. */
  async tick() {
    if (!this.store.settings().automatic || this.active || this.pending || this.updating() || this.workspace.analysing || this.nextSearch() > this.now().getTime() || typeof this.scope() === 'string') return;
    // A search that cannot start now is simply tried again at the next tick.
    await this.startSearch('schedule').catch(() => {});
  }
  private assertFree() {
    if (this.closing.signal.aborted) throw new AppError(409, 'Karva is closing.');
    if (this.updating()) throw new AppError(409, 'Karva is updating. Try again when it has restarted.');
    if (this.workspace.analysing) throw new AppError(409, 'Karva is reading your CV. Try again when it has finished.');
  }
  /** Lets CV work, sign-out or an update go first: a scheduled search is stopped, work the user started is not. */
  async makeRoom() {
    const busy = () => { if (this.pending || this.active?.state.trigger === 'user') throw new AppError(409, 'Karva is working on your jobs. Wait until it has finished, or cancel the search, then try again.'); };
    busy();
    if (this.active) { this.active.controller.abort(); await this.active.done; }
    busy();
  }
  /** Resolves when no search and no single-job work is left. */
  async settled() { await this.active?.done; await this.tasks; }
  async close() {
    for (const timer of this.timers) clearTimeout(timer);
    this.closing.abort(); this.active?.controller.abort();
    await this.settled();
  }

  // Search

  async startSearch(trigger: SearchRun['trigger'] = 'user') {
    const ai = await this.connect();
    this.assertFree();
    if (this.active) throw new AppError(409, 'Karva is already searching.');
    const scope = this.scope();
    if (typeof scope === 'string') throw new AppError(400, scope);
    const state: SearchRun = { id: randomUUID(), status: 'running', trigger, step: 'collect', startedAt: this.stamp(), sources: [], found: 0, added: 0, matched: 0, drafted: 0, leads: 0, notes: [] };
    const controller = new AbortController();
    this.store.saveRun(state);
    const active: ActiveRun = { state, controller, done: Promise.resolve() };
    this.active = active;
    active.done = (async () => {
      try { await this.search(state, scope, ai, controller.signal); state.status = 'completed'; }
      catch (error) {
        state.status = controller.signal.aborted ? 'cancelled' : 'failed';
        // Only messages written for the user are kept; anything else could contain request data.
        if (state.status === 'failed') state.error = error instanceof AppError ? error.message : 'The search stopped because of a problem. What was found so far is saved. Try again later.';
      } finally {
        state.finishedAt = this.stamp(); this.active = undefined;
        try { this.store.saveRun(state); } catch { /* The next start marks the unfinished search as stopped. */ }
      }
    })();
    return structuredClone(state);
  }
  cancelSearch() { this.active?.controller.abort(); }

  private async search(run: SearchRun, scope: Scope, ai: Ai | undefined, signal: AbortSignal) {
    const settings = this.store.settings();
    const step = (name: PipelineStep) => { signal.throwIfAborted(); run.step = name; this.store.saveRun(run); };
    const note = (text: string) => { if (!run.notes.includes(text)) run.notes.push(text); this.store.saveRun(run); };
    const postings = await this.collect(run, scope, settings, signal);
    step('filter');
    await this.keep(run, postings, scope, settings, signal);
    if (!ai) { note('ChatGPT is not connected, so Karva did not compare the jobs with your profile. Connect it in Settings.'); return; }

    let stopped = false;
    /** One request to ChatGPT. A failure never fails the search; a reached limit or refused sign-in ends its AI part. */
    const attempt = async <T>(work: () => Promise<T>): Promise<{ value: T } | { error: unknown }> => {
      try { return { value: await work() }; }
      catch (error) {
        signal.throwIfAborted();
        stopped = limitReached(error) || ['401', '403'].includes(statusOf(error) ?? '');
        note(aiProblem(error));
        return { error };
      }
    };
    const today = () => this.store.usage(berlinDay(this.now()));
    if (!today().scouted && (settings.scoutDaily || run.trigger === 'user')) {
      step('scout');
      this.store.saveUsage({ ...today(), scouted: true });
      const result = await attempt(() => runScout(ai.ask, { facts: scope.facts, tracks: scope.tracks, companies: this.store.companies.all(), leads: this.store.leads.all(), signal, fetch: this.options.fetch, now: this.now() }));
      if ('value' in result) run.leads = this.addLeads(result.value);
      else if (limitReached(result.error)) this.store.saveUsage({ ...today(), scouted: false });
    }
    if (!stopped) { step('match'); await this.matchBatch(run, scope, ai, settings, signal, attempt, () => stopped, note); }
    if (!stopped) { step('write'); await this.writeBest(run, scope, ai, settings, signal, attempt, () => stopped); }
  }

  private async collect(run: SearchRun, { tracks }: Scope, settings: JobSettings, signal: AbortSignal) {
    const companies = this.store.companies.all().filter(company => company.enabled);
    const result = await bounded(signal, 6 * minute, limited => collect({ settings, tracks, companies, signal: limited, fetch: this.options.fetch, adzuna: this.options.adzuna })).catch(error => {
      signal.throwIfAborted();
      throw error instanceof AppError ? error : new AppError(502, 'The job sources did not answer in time. Try again later.');
    });
    signal.throwIfAborted();
    run.sources = result.reports; run.found = result.postings.length;
    this.store.transaction(() => {
      for (const checked of result.companies) {
        // The user may have paused or removed a company meanwhile; only the result of the check is taken over.
        const company = this.store.companies.get(checked.id);
        if (company) this.store.companies.save({ ...company, checkedAt: checked.checkedAt, openJobs: checked.openJobs, error: checked.error });
      }
    });
    if (!result.reports.length) run.notes.push('All job sources are switched off. Switch on at least one in Settings.');
    else if (result.reports.every(report => report.status === 'failed')) throw new AppError(502, 'No job source answered. Check your internet connection and try again.');
    return result.postings;
  }

  /** Stores new relevant postings; a posting already known keeps everything the user did with it. */
  private async keep(run: SearchRun, postings: Posting[], { tracks }: Scope, settings: JobSettings, signal: AbortSignal) {
    const now = this.now(), at = now.toISOString();
    const checked: { posting: Posting; key: string; fit: ReturnType<typeof relevance> }[] = [];
    for (const [index, posting] of postings.entries()) {
      // Thousands of postings take a while; the interface must stay responsive.
      if (index % 50 === 49) { await breathe(); signal.throwIfAborted(); }
      if (!webAddress.test(posting.url)) continue;
      checked.push({ posting, key: jobKey(posting), fit: relevance(posting, tracks, { maxAgeDays: settings.maxAgeDays, now }) });
    }
    this.store.transaction(() => {
      for (const { posting, key, fit } of checked) {
        const known = this.store.findJob({ key, source: posting.source, sourceId: posting.sourceId });
        if (fit) { const report = run.sources.find(item => item.source === posting.source); if (report) report.kept++; }
        if (known) { skipInvalid(() => this.store.saveJob(this.seenAgain(known, posting, fit, at))); continue; }
        if (!fit) continue;
        if (skipInvalid(() => this.store.saveJob({
          id: randomUUID(), key, source: posting.source, sourceId: posting.sourceId, url: posting.url, title: posting.title, company: posting.company, location: posting.location, remote: posting.remote,
          description: posting.description, postedAt: posting.postedAt, companyId: posting.companyId, foundAt: at, lastSeenAt: at, alsoOn: [], trackIds: fit.trackIds, relevance: fit.score,
          stage: 'new', notes: '', nextAction: '', history: [{ at, message: posting.companyId ? 'Found on the company’s career page.' : `Found on ${posting.source.replace(/^\p{Ll}/u, letter => letter.toUpperCase())}.` }],
        }))) run.added++;
      }
      this.store.prune(now);
      this.store.saveRun(run);
    });
  }
  private seenAgain(job: Job, posting: Posting, fit: ReturnType<typeof relevance>, at: string): Job {
    const seen: Job = { ...job, lastSeenAt: at, ...(fit ? { relevance: fit.score, trackIds: fit.trackIds } : {}) };
    if (posting.source !== job.source) return posting.url === job.url || job.alsoOn.some(other => other.source === posting.source || other.url === posting.url) ? seen : { ...seen, alsoOn: [...job.alsoOn, { source: posting.source, url: posting.url }] };
    if (posting.sourceId !== job.sourceId) return seen;
    // Once a posting was compared or the user works with it, its text stays as it was then.
    return job.match || job.stage !== 'new' ? { ...seen, url: posting.url } : { ...seen, url: posting.url, description: posting.description, postedAt: posting.postedAt ?? job.postedAt };
  }
  private addLeads(leads: Lead[]) {
    const known = new Set(this.store.leads.all().map(lead => lead.url));
    const fresh = leads.filter(lead => webAddress.test(lead.url) && !known.has(lead.url));
    return this.store.transaction(() => fresh.filter(lead => skipInvalid(() => this.store.leads.save(lead))).length);
  }

  private spend(kind: 'matches' | 'drafts', amount: number) { const usage = this.store.usage(berlinDay(this.now())); this.store.saveUsage({ ...usage, [kind]: Math.max(0, usage[kind] + amount) }); }
  private left(kind: 'matches' | 'drafts') { const settings = this.store.settings(); return (kind === 'matches' ? settings.matchesPerDay : settings.draftsPerDay) - this.store.usage(berlinDay(this.now()))[kind]; }
  /** Always starts from the stored job: the user may have moved it or written notes while ChatGPT was working. */
  private change(id: string, changes: (job: Job) => Partial<Job>, message?: string) {
    const job = this.store.job(id);
    if (!job) return undefined;
    const history: JobEvent[] = message ? [...job.history, { at: this.stamp(), message }].slice(-100) : job.history;
    return this.store.saveJob({ ...job, ...changes(job), history });
  }
  private saveMatches(ids: string[], { matches }: Awaited<ReturnType<typeof matchJobs>>) {
    let saved = 0;
    for (const id of ids) {
      const match = matches.get(id);
      if (match && skipInvalid(() => this.change(id, () => ({ match, matchError: undefined })))) saved++;
      else this.change(id, () => ({ matchError: 'ChatGPT did not return a usable comparison for this job. Try again.' }));
    }
    return saved;
  }

  private async matchBatch(run: SearchRun, scope: Scope, ai: Ai, settings: JobSettings, signal: AbortSignal, attempt: <T>(work: () => Promise<T>) => Promise<{ value: T } | { error: unknown }>, stopped: () => boolean, note: (text: string) => void) {
    const tried = new Set<string>();
    // A posting no source has shown for a week is probably filled; it is not worth plan usage.
    const online = new Date(this.now().getTime() - 7 * 24 * hour).toISOString();
    const waiting = () => this.store.jobs().filter(job => (job.stage === 'saved' || job.stage === 'preparing' || (job.stage === 'new' && job.lastSeenAt >= online))
      && job.match?.profileKey !== scope.key && !tried.has(job.id) && !this.working.has(job.id))
      // Failed ones go last, so one unreadable posting cannot use up every day's limit.
      .sort((a, b) => Number(!!a.matchError) - Number(!!b.matchError) || Number(b.stage !== 'new') - Number(a.stage !== 'new') || b.relevance - a.relevance || (b.postedAt ?? '').localeCompare(a.postedAt ?? ''));
    let failures = 0;
    while (this.left('matches') > 0 && failures < 2 && !stopped()) {
      signal.throwIfAborted();
      const group = waiting().slice(0, Math.min(4, this.left('matches')));
      if (!group.length) break;
      const ids = group.map(job => job.id);
      for (const id of ids) { tried.add(id); this.working.set(id, 'matching'); }
      this.spend('matches', ids.length);
      try {
        const result = await attempt(() => matchJobs(ai.ask, { facts: scope.facts, jobs: group, tracks: scope.tracks, model: ai.model, signal, now: this.now() }));
        signal.throwIfAborted();
        if ('value' in result) { run.matched += this.saveMatches(ids, result.value); this.store.saveRun(run); }
        else if (stopped()) this.spend('matches', -ids.length);
        else { failures++; for (const id of ids) this.change(id, () => ({ matchError: aiProblem(result.error) })); }
      } finally { for (const id of ids) this.working.delete(id); }
    }
    const rest = waiting().length;
    if (rest && !stopped() && failures < 2) note(settings.matchesPerDay ? `Today’s limit of ${settings.matchesPerDay} comparisons is used. ${rest} more ${rest === 1 ? 'job is' : 'jobs are'} waiting for tomorrow.` : 'Comparing jobs with your profile is switched off in Settings.');
  }

  private async writeBest(run: SearchRun, scope: Scope, ai: Ai, settings: JobSettings, signal: AbortSignal, attempt: <T>(work: () => Promise<T>) => Promise<{ value: T } | { error: unknown }>, stopped: () => boolean) {
    while (settings.draftsPerDay && this.left('drafts') > 0 && !stopped()) {
      signal.throwIfAborted();
      const drafts = this.store.currentDrafts();
      const job = this.store.jobs().filter(job => job.stage === 'new' && job.match?.verdict === 'apply' && job.match.profileKey === scope.key && !drafts.has(job.id) && !this.working.has(job.id) && !this.unwritable.has(job.id))
        .sort((a, b) => b.match!.score - a.match!.score || b.relevance - a.relevance)[0];
      if (!job) return;
      this.working.set(job.id, 'writing');
      this.spend('drafts', 1);
      try {
        const result = await attempt(() => this.write(ai, job, {}, signal));
        if ('value' in result) { run.drafted++; this.store.saveRun(run); this.change(job.id, () => ({}), 'Karva wrote a CV and cover letter for you to check.'); }
        else if (stopped()) this.spend('drafts', -1);
        else { this.unwritable.add(job.id); this.change(job.id, () => ({}), `The documents could not be written. ${aiProblem(result.error)}`); }
      } finally { this.working.delete(job.id); }
    }
  }
  private async write(ai: Ai, job: Job, choice: z.infer<typeof draftRequestSchema>, signal: AbortSignal): Promise<Draft> {
    const profile = this.workspace.database.accepted();
    const original = profile && this.workspace.database.original(profile.documentId);
    if (!original) throw new AppError(400, 'The CV file of your accepted profile is missing. Import your CV again.');
    const facts = this.facts();
    const prompts = { cv: this.prompt('cv', choice.cvPromptId), letter: this.prompt('letter', choice.letterPromptId) };
    const language: Language = choice.language ?? (job.match?.postingLanguage === 'German' ? 'German' : 'English');
    const written = await writeDraft(ai.ask, { facts, paragraphs: await cvParagraphs(original), job, prompts, language, signal });
    signal.throwIfAborted();
    const at = this.stamp();
    return this.store.saveDraft({
      ...written, id: randomUUID(), jobId: job.id, revision: 0, createdAt: at, updatedAt: at, language, model: ai.model, documentId: profile.documentId, profileKey: profileKey(facts),
      prompts: { cv: { id: prompts.cv.id, name: prompts.cv.name }, letter: { id: prompts.letter.id, name: prompts.letter.name } },
    });
  }

  // Single jobs

  private requireJob(id: string) { const job = this.store.job(id); if (!job) throw new AppError(404, 'This job is no longer in your list.'); return job; }
  /** Puts work on one job behind earlier requests. `failed` gets a message that is safe to show. */
  private async enqueue(id: string, kind: 'matching' | 'writing', prepare: () => void, work: (ai: Ai, signal: AbortSignal) => Promise<void>, failed: (message: string) => void) {
    this.requireJob(id);
    const ai = await this.connect();
    this.assertFree(); this.requireJob(id);
    if (!this.workspace.database.accepted()) throw new AppError(400, 'Accept your profile first. Karva uses only facts you checked.');
    if (!ai) throw new AppError(400, 'Connect ChatGPT and choose a model in Settings first.');
    if (this.working.has(id)) throw new AppError(409, 'Karva is already working on this job.');
    prepare();
    this.working.set(id, kind); this.pending++;
    this.tasks = this.tasks.then(async () => {
      try { this.closing.signal.throwIfAborted(); await work(ai, this.closing.signal); }
      catch (error) { if (!this.closing.signal.aborted) failed(aiProblem(error)); }
    }).catch(() => {}).finally(() => { this.working.delete(id); this.pending--; });
  }
  requestMatch(id: string) {
    return this.enqueue(id, 'matching', () => {}, async (ai, signal) => {
      const tracks = this.workspace.database.draft()?.tracks.filter(track => track.enabled && track.approved) ?? [];
      this.spend('matches', 1);
      this.saveMatches([id], await matchJobs(ai.ask, { facts: this.facts(), jobs: [this.requireJob(id)], tracks, model: ai.model, signal, now: this.now() }));
    }, message => { this.change(id, () => ({ matchError: message })); });
  }
  requestDraft(id: string, input: unknown) {
    const choice = draftRequestSchema.parse(input);
    if (choice.cvPromptId) this.prompt('cv', choice.cvPromptId);
    if (choice.letterPromptId) this.prompt('letter', choice.letterPromptId);
    return this.enqueue(id, 'writing', () => { if (['new', 'saved'].includes(this.requireJob(id).stage)) this.moveTo(id, 'preparing'); }, async (ai, signal) => {
      this.spend('drafts', 1);
      await this.write(ai, this.requireJob(id), choice, signal);
      this.unwritable.delete(id);
      this.change(id, () => ({}), 'Karva wrote a CV and cover letter for you to check.');
    }, message => { this.change(id, () => ({}), `The documents could not be written. ${message}`); });
  }
  private moveTo(id: string, stage: Stage, changes: Partial<Job> = {}) {
    const job = this.requireJob(id);
    if (job.stage === stage) return this.change(id, () => changes)!;
    // Moving back from a later step keeps the day of the application; applying again after more work gets a new one.
    const applied = stage === 'applied' && (!job.appliedAt || !['interview', 'offer', 'rejected', 'withdrawn'].includes(job.stage));
    return this.store.transaction(() => {
      if (applied) {
        const sent = this.store.drafts(id).find(draft => draft.approvedAt);
        if (sent && !sent.submittedAt) this.store.saveDraft({ ...sent, submittedAt: this.stamp() });
      }
      return this.change(id, () => ({ ...changes, stage, ...(applied ? { appliedAt: this.stamp() } : {}) }), `Moved to ${stageNames[stage]}.`)!;
    });
  }
  updateJob(id: string, input: unknown): Job {
    const { stage, nextActionAt, ...text } = jobPatchSchema.parse(input);
    const job = this.requireJob(id);
    const changes: Partial<Job> = { ...Object.fromEntries(Object.entries(text).filter(([, value]) => value !== undefined)), ...(nextActionAt !== undefined ? { nextActionAt: nextActionAt || undefined } : {}) };
    return this.moveTo(id, stage ?? job.stage, changes);
  }
  /** A posting the user copied by hand, for example from LinkedIn. Karva never opens its address. */
  addJob(input: unknown): Job {
    const pasted = pastedSchema.parse(input);
    const host = pasted.url ? new URL(pasted.url).hostname.replace(/^www\./, '') : '';
    const source = /(^|\.)linkedin\.com$/.test(host) ? 'LinkedIn' : /(^|\.)arbeitsagentur\.de$/.test(host) ? 'Bundesagentur für Arbeit' : host || 'Added by you';
    const key = jobKey(pasted), at = this.stamp();
    const known = this.store.findJob({ key, source, sourceId: '' });
    if (known) {
      if (pasted.url && pasted.url !== known.url && !known.alsoOn.some(other => other.url === pasted.url)) this.change(known.id, job => ({ alsoOn: [...job.alsoOn, { source, url: pasted.url }] }));
      // The pasted text is usually the complete one, but it must not change what a comparison or draft was based on.
      if (!known.match && !this.store.drafts(known.id).length) this.change(known.id, () => ({ description: pasted.description }));
      return ['new', 'dismissed'].includes(known.stage) ? this.moveTo(known.id, 'saved') : this.requireJob(known.id);
    }
    const scope = this.scope(), id = randomUUID();
    const fit = typeof scope === 'string' ? undefined : relevance({ ...pasted, source, sourceId: id, remote: false }, scope.tracks, { maxAgeDays: this.store.settings().maxAgeDays, now: this.now() });
    return this.store.saveJob({ ...pasted, id, key, source, sourceId: id, remote: false, foundAt: at, lastSeenAt: at, alsoOn: [], trackIds: fit?.trackIds ?? [], relevance: fit?.score ?? 0, stage: 'saved', notes: '', nextAction: '', history: [{ at, message: 'You added this job.' }] });
  }

  // Documents

  private requireDraft(id: string) { const draft = this.store.draft(id); if (!draft) throw new AppError(404, 'These documents no longer exist.'); return draft; }
  /** Only the current version may change, so an old tab cannot replace newer work. */
  private currentDraft(id: string, revision: number) {
    const draft = this.requireDraft(id);
    if (draft.revision !== revision || this.store.drafts(draft.jobId)[0].id !== id) throw new AppError(409, 'These documents changed in the meantime. Reload before saving.');
    return draft;
  }
  draft(id: string) { return this.requireDraft(id); }
  async updateDraft(id: string, input: unknown): Promise<Draft> {
    const patch = draftPatchSchema.parse(input);
    const original = this.workspace.database.original(this.currentDraft(id, patch.revision).documentId);
    if (!original) throw new AppError(404, 'The CV file of this version is missing.');
    const paragraphs = new Map((await cvParagraphs(original)).map(paragraph => [paragraph.index, paragraph]));
    const draft = this.currentDraft(id, patch.revision);
    if (new Set(patch.cvEdits.map(edit => edit.paragraph)).size !== patch.cvEdits.length) throw new AppError(400, 'A CV paragraph was changed twice. Reload and try again.');
    const edits = new Map(draft.cvEdits.map(edit => [edit.paragraph, edit]));
    for (const { paragraph, action, text } of patch.cvEdits) {
      const source = paragraphs.get(paragraph), before = edits.get(paragraph);
      if (!source?.editable) throw new AppError(400, 'This part of the CV cannot be changed.');
      if (action === 'rewrite' && !text) throw new AppError(400, 'Write the new text, or remove the paragraph.');
      if (action === 'keep' || (action === 'rewrite' && text === source.text)) { edits.delete(paragraph); continue; }
      if (before && before.action === action && (action === 'remove' || before.text === text)) continue;
      edits.set(paragraph, { paragraph, action, text: action === 'remove' ? '' : text, factIds: before?.factIds ?? [], reason: 'Changed by you', original: source.text });
    }
    const cvEdits = [...edits.values()].sort((a, b) => a.paragraph - b.paragraph);
    const old = draft.letter.paragraphs, sameCount = old.length === patch.letter.paragraphs.length;
    const letter: Draft['letter'] = { ...patch.letter, paragraphs: patch.letter.paragraphs.map((text, index) => old.find(paragraph => paragraph.text.trim() === text) ?? { text, factIds: sameCount ? old[index].factIds : [], postingQuote: sameCount ? old[index].postingQuote : '' }) };
    const issues = [...checkDraft({ cvEdits, letter, facts: this.facts(), job: this.requireJob(draft.jobId), userEdited: true }), ...keptFindings(draft.issues, cvEdits, letter)];
    const at = this.stamp(), { approvedAt, submittedAt: _, ...content } = draft;
    // An approved version stays exactly as it was approved; editing it starts a new one.
    return this.store.saveDraft({ ...content, ...(approvedAt ? { id: randomUUID(), revision: 0, createdAt: at } : { revision: draft.revision + 1 }), updatedAt: at, cvEdits, letter, issues });
  }
  approveDraft(id: string, input: unknown): Draft {
    const draft = this.currentDraft(id, z.object({ revision: z.number().int().nonnegative() }).parse(input).revision);
    if (draft.approvedAt) return draft;
    const approved = this.store.saveDraft({ ...draft, approvedAt: this.stamp() });
    this.change(draft.jobId, () => ({}), 'You approved the CV and cover letter.');
    return approved;
  }
  async download(id: string, kind: PromptKind): Promise<{ file: Buffer; disposition: string }> {
    const draft = this.requireDraft(id);
    if (!draft.approvedAt) throw new AppError(409, 'Check and approve these documents before downloading them.');
    const job = this.requireJob(draft.jobId), { name, contact } = senderDetails(this.facts());
    const disposition = attachment([name, job.company, kind === 'cv' ? 'CV' : draft.language === 'German' ? 'Anschreiben' : 'Cover letter']);
    // Dated on approval, so the same version always gives the same letter.
    if (kind === 'letter') return { disposition, file: letterDocx({ letter: draft.letter, language: draft.language, name, contact, company: job.company, date: new Date(draft.approvedAt) }) };
    const original = this.workspace.database.original(draft.documentId);
    if (!original) throw new AppError(404, 'The CV file of this version is missing.');
    return { disposition, file: await applyCvEdits(original, draft.cvEdits.map(({ paragraph, action, text }) => ({ paragraph, action, text }))) };
  }

  // Settings, companies, leads and prompts

  updateSettings(input: unknown): JobSettings {
    const { sources, ...changes } = settingsPatchSchema.parse(input), current = this.store.settings();
    this.store.saveSettings({ ...current, ...changes, sources: { ...current.sources, ...sources } });
    return this.store.settings();
  }
  private requireCompany(id: string) { const company = this.store.companies.get(id); if (!company) throw new AppError(404, 'This company is no longer in your list.'); return company; }
  async addCompany(input: unknown): Promise<Company> {
    const { url, name } = z.object({ url: z.string().trim().min(1).max(2000), name: z.string().trim().max(100).optional() }).parse(input);
    const board = parseBoardUrl(url);
    if (!board) throw new AppError(400, 'Karva cannot read this page. Paste a job page from Greenhouse, Lever, Ashby, Personio, SmartRecruiters or Recruitee.');
    const readable = board.slug.split(/[-_]+/).map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ').trim() || board.slug;
    let postings: Posting[];
    // The board module only throws messages written for the user.
    try { postings = await bounded(this.closing.signal, 45_000, signal => fetchBoard(board, { name: name || readable }, { signal, fetch: this.options.fetch })); }
    catch (error) { throw new AppError(400, error instanceof Error && !this.closing.signal.aborted ? error.message : 'This job page did not answer. Try again later.'); }
    const known = this.findCompany(board.provider, board.slug), checked = { enabled: true, checkedAt: this.stamp(), openJobs: postings.length, error: undefined };
    if (known) return this.store.companies.save({ ...known, ...(name ? { name } : {}), ...checked });
    return this.store.companies.save({ id: randomUUID(), name: name || readable, ...board, origin: 'user', ...checked });
  }
  updateCompany(id: string, input: unknown): Company {
    const { enabled } = z.object({ enabled: z.boolean() }).parse(input);
    return this.store.companies.save({ ...this.requireCompany(id), enabled });
  }
  removeCompany(id: string) { this.store.companies.delete(this.requireCompany(id).id); }
  updateLead(id: string, input: unknown): Lead {
    const { action } = z.object({ action: z.enum(['follow', 'dismiss']) }).parse(input);
    const lead = this.store.leads.get(id);
    if (!lead) throw new AppError(404, 'This suggestion is no longer in your list.');
    if (action === 'follow' && lead.board) {
      const { provider, slug, openJobs } = lead.board, known = this.findCompany(provider, slug);
      this.store.companies.save(known ? { ...known, enabled: true } : { id: randomUUID(), name: lead.company, provider, slug, origin: 'scout', enabled: true, openJobs });
    }
    return this.store.leads.save({ ...lead, status: action === 'follow' ? 'followed' : 'dismissed' });
  }
  prompts(): WritingPrompt[] {
    const { custom, defaults } = this.store.prompts();
    const all = [...builtinPrompts, ...custom.map(prompt => ({ ...prompt, builtin: false }))];
    const chosen = Object.fromEntries(promptKinds.map(kind => [kind, (all.find(prompt => prompt.kind === kind && prompt.id === defaults[kind]) ?? all.find(prompt => prompt.kind === kind && prompt.builtin))?.id]));
    return all.map(prompt => ({ ...prompt, isDefault: chosen[prompt.kind] === prompt.id }));
  }
  private prompt(kind: PromptKind, id?: string) {
    const prompt = this.prompts().find(item => item.kind === kind && (id ? item.id === id : item.isDefault));
    if (!prompt) throw new AppError(400, 'This writing style no longer exists. Choose another one.');
    return prompt;
  }
  private requirePrompt(id: string) { const prompt = this.prompts().find(item => item.id === id); if (!prompt) throw new AppError(404, 'This writing style no longer exists.'); return prompt; }
  private ownPrompt(id: string) { const prompt = this.requirePrompt(id); if (prompt.builtin) throw new AppError(400, 'Karva’s own writing styles cannot be changed. Make a copy and edit that.'); return prompt; }
  addPrompt(input: unknown): WritingPrompt {
    const prompt = { ...promptInputSchema.parse(input), id: randomUUID() }, { custom, defaults } = this.store.prompts();
    if (custom.length >= 30) throw new AppError(400, 'You have 30 writing styles. Delete one before adding another.');
    this.store.savePrompts([...custom, prompt], defaults);
    return this.requirePrompt(prompt.id);
  }
  updatePrompt(id: string, input: unknown): WritingPrompt {
    this.ownPrompt(id);
    const changes = promptInputSchema.pick({ name: true, text: true }).partial().parse(input), { custom, defaults } = this.store.prompts();
    this.store.savePrompts(custom.map(prompt => prompt.id === id ? { ...prompt, name: changes.name ?? prompt.name, text: changes.text ?? prompt.text } : prompt), defaults);
    return this.requirePrompt(id);
  }
  defaultPrompt(id: string): WritingPrompt {
    const { custom, defaults } = this.store.prompts();
    this.store.savePrompts(custom, { ...defaults, [this.requirePrompt(id).kind]: id });
    return this.requirePrompt(id);
  }
  removePrompt(id: string) {
    this.ownPrompt(id);
    const { custom, defaults } = this.store.prompts();
    this.store.savePrompts(custom.filter(prompt => prompt.id !== id), Object.fromEntries(Object.entries(defaults).filter(([, chosen]) => chosen !== id)));
  }

  // Views

  snapshot(): JobsSnapshot {
    const key = profileKey(this.facts()), scope = this.scope(), settings = this.store.settings(), drafts = this.store.currentDrafts(), usage = this.store.usage(berlinDay(this.now()));
    const jobs = this.store.jobs().map(({ description: _description, history: _history, match, ...job }): JobSummary => {
      const draft = drafts.get(job.id);
      return {
        ...job,
        ...(match ? { match: { score: match.score, verdict: match.verdict, summary: match.summary, stale: match.profileKey !== key, gaps: match.requirements.filter(item => item.status === 'gap').length } } : {}),
        ...(draft ? { draft: { id: draft.id, approved: !!draft.approvedAt, issues: draft.issues.length } } : {}),
      };
    });
    const blocked = typeof scope === 'string' ? scope : undefined;
    return {
      jobs, run: this.active?.state ?? this.store.lastRun(), settings, companies: this.store.companies.all(), leads: this.store.leads.all(), prompts: this.prompts(),
      working: Object.fromEntries(this.working), usedToday: { matches: usage.matches, drafts: usage.drafts }, adzunaReady: !!this.options.adzuna, blocked,
      ...(settings.automatic && this.startedAt !== undefined && !blocked && !this.active ? { nextSearchAt: new Date(Math.max(this.nextSearch(), this.now().getTime())).toISOString() } : {}),
    };
  }
  detail(id: string): JobDetail {
    const job = this.requireJob(id), facts = this.facts(), versions = this.store.drafts(id);
    return {
      job, stale: !!job.match && job.match.profileKey !== profileKey(facts), draft: versions[0],
      draftVersions: versions.map(draft => ({ id: draft.id, createdAt: draft.createdAt, approved: !!draft.approvedAt, submitted: !!draft.submittedAt, prompts: `${draft.prompts.cv.name} · ${draft.prompts.letter.name}` })),
      facts: Object.fromEntries(facts.map(fact => [fact.id, { label: fact.label, value: fact.value }])),
    };
  }
}

/** The checker does not read user edits, so its findings stay only while the words they are about are still there. */
export function keptFindings(issues: DraftIssue[], cvEdits: CvEdit[], letter: Draft['letter']): DraftIssue[] {
  const has = (text: string | undefined, quote: string) => !!quote.trim() && !!text?.includes(quote);
  return issues.flatMap(issue => {
    if (issue.by !== 'checker') return [];
    const [area, place] = issue.where.split(':');
    if (area === 'cv') return has(cvEdits.find(edit => edit.paragraph === Number(place))?.text, issue.quote) ? [issue] : [];
    if (place === 'subject' || place === 'greeting' || place === 'closing') return has(letter[place], issue.quote) ? [issue] : [];
    // Removing a paragraph moves the ones after it.
    const index = has(letter.paragraphs[Number(place)]?.text, issue.quote) ? Number(place) : letter.paragraphs.findIndex(paragraph => has(paragraph.text, issue.quote));
    return index < 0 ? [] : [{ ...issue, where: `letter:${index}` }];
  });
}
