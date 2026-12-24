import { randomUUID } from 'node:crypto';
import { setImmediate as breathe } from 'node:timers/promises';
import { z } from 'zod';
import { createAsk, Refusal, refusal, safeAiError, type Ask } from '../ai.ts';
import { resolvePart, unavailableNote } from '../ai-parts.ts';
import { AppError, type Fact, type Profile, type SearchTrack } from '../domain.ts';
import { cleanValue } from '../facts.ts';
import { readJson, writeJson } from '../storage.ts';
import type { WorkspaceService } from '../workspace.ts';
import { fetchBoard, parseBoardUrl } from './boards.ts';
import { checkDraft } from './claims.ts';
import { cvCheck } from './cvcheck.ts';
import { applyCvEdits, cvParagraphs, cvStructure, letterDocx } from './docx.ts';
import { feeds as knownFeeds } from './feeds/registry.ts';
import { jobKey, languageTwins, relevance, sameText } from './filter.ts';
import { matchJobs, profileKey, shareableFacts } from './match.ts';
import { PdfMaker, type PdfOptions } from './pdf.ts';
import { builtinPrompts } from './prompts.ts';
import { runScout } from './scout.ts';
import { collect, feedReports, type Collected, type Feeds, type Finished } from './sources.ts';
import { starterCompanies } from './starter-companies.ts';
import { JobStore } from './store.ts';
import {
  aiParts, draftPatchSchema, languages, promptInputSchema, promptKinds, settingsSchema, stages,
  type AiPart, type Company, type CvEdit, type Draft, type DraftIssue, type Job, type JobDetail, type JobEvent, type JobSettings, type JobsSnapshot, type JobSummary, type Language,
  type Lead, type PipelineStep, type Posting, type PromptKind, type SearchRun, type SourceKeysReady, type Stage, type Thinking, type WritingPrompt,
} from './types.ts';
import { writeDraft } from './writer.ts';

const minute = 60_000, hour = 60 * minute;
/** With at most eight requests each time, this stays below the 100 free requests a day. */
const joobleHours = 3;
/** Fewer waiting job pages are not worth a note. */
const manyPages = 20;
const webAddress = /^https?:\/\/[^\s]+$/i;
const stageNames: Record<Stage, string> = { new: 'New', saved: 'Saved', preparing: 'Preparing', applied: 'Applied', interview: 'Interview', offer: 'Offer', rejected: 'Rejected', withdrawn: 'Withdrawn', dismissed: 'Dismissed' };
const berlinDay = (date: Date) => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Europe/Berlin' }).format(date);
const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value);

const pastedSchema = z.object({
  title: z.string().trim().min(1).max(200), company: z.string().trim().min(1).max(120), location: z.string().trim().max(200),
  url: z.string().trim().max(2000).refine(value => !value || (webAddress.test(value) && URL.canParse(value))), description: z.string().trim().min(80).max(30_000),
});
const jobPatchSchema = z.object({ stage: z.enum(stages), notes: z.string().trim().max(5000), nextAction: z.string().trim().max(300), nextActionAt: z.string().refine(value => !value || isDate(value)), appliedAt: z.string().refine(isDate) }).partial();
const settingsPatchSchema = settingsSchema.partial().extend({ sources: settingsSchema.shape.sources.extend({ jooble: z.boolean() }).partial().optional() });
/** The formats the two services hand out. The Jooble key becomes part of an address, so nothing else may get in. */
const adzunaAppId = z.string().regex(/^[a-z0-9]{6,40}$/i), adzunaAppKey = z.string().regex(/^[a-z0-9]{20,64}$/i), joobleKey = z.string().regex(/^[a-z0-9-]{20,64}$/i);
const storedKeysSchema = z.object({ adzunaAppId, adzunaAppKey, joobleKey }).partial();
export type SourceKeys = z.infer<typeof storedKeysSchema>;
const keysInputSchema = z.strictObject({ adzunaAppId: z.string().trim().max(200), adzunaAppKey: z.string().trim().max(200), joobleKey: z.string().trim().max(200) }).partial();
const keyFile = 'source-keys.json';
/** The user's own keys for job sites. An unreadable file must not keep Karva from starting; the keys can be entered again. */
export async function loadSourceKeys(dir: string): Promise<SourceKeys> { return storedKeysSchema.safeParse(await readJson(keyFile, dir).catch(() => undefined)).data ?? {}; }
export const usableJoobleKey = (key: string | undefined) => joobleKey.safeParse(key).data;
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
/** The AI library wraps the real reason, so the whole chain is read. The text is only searched, never shown: it can contain request data. */
function reasons(error: unknown) {
  const messages: string[] = [];
  for (let next = error; next instanceof Error && messages.length < 6; next = next.cause) messages.push(next.message);
  return messages.join('\n');
}
const statusOf = (error: unknown) => reasons(error).match(/HTTP (\d{3})/)?.[1];
const limitReached = (error: unknown) => statusOf(error) === '429' || /\(\w*(?:rate_limit|usage_limit|usage_unavailable)\w*\)/.test(reasons(error));
/** ChatGPT gave no answer because of the plan or the sign-in, so nothing of the daily limits was used. */
const turnedAway = (error: unknown) => limitReached(error) || ['401', '403'].includes(statusOf(error) ?? '');
const aiProblem = (error: unknown) => { if (error instanceof AppError) return error.message; const status = limitReached(error) ? '429' : statusOf(error); return safeAiError(status ? new Error(`HTTP ${status}`) : error); };

/** File names must survive every system; the readable name travels beside a plain one. */
export function attachment(parts: string[], type: 'docx' | 'pdf' = 'docx') {
  const name = `${parts.map(part => [...part.normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Cs}\\/:*?"<>|]+/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, 80).join('')).filter(Boolean).join(' - ')}.${type}`;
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

/** One way to ask ChatGPT for every part, and what the user should know about the models. */
type Ai = Record<AiPart, { ask: Ask; model: string }> & { notes: string[] };
type Scope = { profile: Profile; facts: Fact[]; key: string; tracks: SearchTrack[] };
type Attempt = <T>(work: () => Promise<T>) => Promise<{ value: T } | { error: unknown }>;
/** The AI part of one search: it ends when ChatGPT stops answering, and follows a profile or track the user changes meanwhile. */
type AiWork = { run: SearchRun; ai: Ai; settings: JobSettings; signal: AbortSignal; attempt: Attempt; stopped: () => boolean; note: (text: string) => void; scope: () => Scope | undefined };
type ActiveRun = { state: SearchRun; controller: AbortController; done: Promise<void> };
export type JobServiceOptions = {
  ask?: (model: string, thinking: Thinking) => Ask; fetch?: typeof fetch; now?: () => Date;
  /** Keys from the environment; the ones the user stored go first. */
  adzuna?: { appId: string; appKey: string }; jooble?: string; keys?: SourceKeys; feeds?: Feeds;
  /** How Microsoft Word is reached; tests replace it. */
  pdf?: PdfOptions;
};

/** Finds, checks and prepares jobs. One search runs at a time; work the user asks for on a single job runs beside it, one after another. */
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
  /** Jobs whose documents failed in an automatic search; tried again only on request, after a restart or with other AI models. */
  private readonly unwritable = new Set<string>();
  private writers = '';
  /** Scheduled searches in a row that reached no source, for example right after the computer woke up. */
  private offline = 0;
  /** Sign-ins completed before ChatGPT last stopped a search; a later one makes that message outdated. */
  private stoppedAfter = 0;
  /** Readings of a search that was stopped before it could save them. */
  private finished: Finished = new Map();
  private keys: SourceKeys;
  private savingKeys: Promise<unknown> = Promise.resolve();
  private readonly pdf: PdfMaker;
  /** CV files read for the CV check. An imported file never changes, so each is read once. */
  private readonly cvs = new Map<string, Promise<{ paragraphs: Awaited<ReturnType<typeof cvParagraphs>>; structure: Awaited<ReturnType<typeof cvStructure>> } | undefined>>();
  constructor(private readonly workspace: WorkspaceService, private readonly options: JobServiceOptions = {}) {
    this.keys = options.keys ?? {};
    this.store = new JobStore(workspace.database.db);
    this.pdf = new PdfMaker(workspace.dir, options.pdf);
    this.addStarters();
    workspace.makeRoom = () => this.makeRoom();
  }
  private now() { return this.options.now?.() ?? new Date(); }
  private stamp() { return this.now().toISOString(); }
  private addStarters() {
    const known = new Set(this.store.knownStarters());
    const all: Pick<Company, 'name' | 'provider' | 'slug' | 'group'>[] = [...starterCompanies, ...(this.options.feeds?.list ?? knownFeeds).map(({ id, name, group }) => ({ name, provider: 'feed' as const, slug: id, group }))];
    const missing = all.filter(({ provider, slug }) => !known.has(`${provider}:${slug}`));
    if (!missing.length) return;
    this.store.transaction(() => {
      for (const { name, provider, slug, group } of all) {
        const company = this.findCompany(provider, slug);
        if (company) { if (group && company.origin === 'starter' && !company.group) this.store.companies.save({ ...company, group }); }
        else if (!known.has(`${provider}:${slug}`)) this.store.companies.save({ id: randomUUID(), name, provider, slug, origin: 'starter', enabled: true, ...(group ? { group } : {}) });
      }
      this.store.saveKnownStarters([...known, ...missing.map(({ provider, slug }) => `${provider}:${slug}`)]);
    });
  }
  private findCompany(provider: string, slug: string) { return this.store.companies.all().find(company => company.provider === provider && company.slug.toLowerCase() === slug.toLowerCase()); }

  private facts() { return this.workspace.database.accepted()?.facts.filter(fact => fact.status === 'accepted') ?? []; }
  private scope(): Scope | string {
    const profile = this.workspace.database.accepted();
    if (!profile) return 'Accept your profile first. Karva checks jobs only against facts you confirmed.';
    const tracks = this.workspace.database.draft()?.tracks.filter(track => track.enabled && track.approved) ?? [];
    if (!tracks.length) return 'Approve at least one search track first, so Karva knows which jobs to look for.';
    const facts = this.facts();
    return { profile, facts, key: profileKey(facts), tracks };
  }
  private async connect(): Promise<Ai | undefined> {
    const { models, store } = this.workspace, setup = await models.current();
    if (!setup) return undefined;
    // Perhaps only the old model could not write them.
    const writers = JSON.stringify((['write', 'check'] as const).map(name => { const { model, thinking } = resolvePart(name, setup); return [model, thinking]; }));
    if (writers !== this.writers) { this.writers = writers; this.unwritable.clear(); }
    const notes = setup.catalog ? [] : ['Karva could not read the list of ChatGPT models, so it used your main model for everything.'];
    const parts = aiParts.map(name => {
      const used = resolvePart(name, setup), ask = (this.options.ask ?? ((model, thinking) => createAsk(model, store, thinking)))(used.model, used.thinking);
      const missing = setup.catalog && name !== 'cv' && unavailableNote(name, used);
      if (missing) notes.push(missing);
      const bound: Ask = options => bounded(options.signal, used.thinking === 'high' ? 5 * minute : options.webSearch ? 4 * minute : 3 * minute, async signal => {
        // An answer asked for before ChatGPT stopped says nothing about now.
        const stopped = this.lastRun()?.aiStopped, answer = await ask({ ...options, signal }).catch(error => {
          const refused = refusal(error, name, used);
          if (refused) models.expire();
          throw refused ?? error;
        });
        if (stopped) this.forgetStop();
        return answer;
      });
      return [name, { model: used.model, ask: bound }] as const;
    });
    return { ...Object.fromEntries(parts) as Record<AiPart, Ai[AiPart]>, notes };
  }
  private lastRun() { return this.active?.state ?? this.store.lastRun(); }
  /** ChatGPT works again, so the last search must not go on telling the user to reconnect or to wait. */
  private forgetStop() {
    const run = this.lastRun();
    if (!run?.aiStopped) return;
    run.notes = run.notes.filter(note => note !== run.aiStopped); delete run.aiStopped;
    this.store.saveRun(run);
  }
  /** The user signed in again or had a CV read since the last search. */
  private noticeReconnect() {
    const { signIns, database } = this.workspace, run = this.lastRun(), read = run?.aiStopped && run.finishedAt ? database.latestRun() : undefined;
    if (signIns > this.stoppedAfter || read?.status === 'completed' && read.createdAt > run!.finishedAt!) this.forgetStop();
    this.stoppedAfter = signIns;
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
    const wait = last?.trigger === 'schedule' && unreachable(last) ? ([2, 2, 5, 15][this.offline] ?? 60) * minute : hour;
    return Math.max(last ? Date.parse(last.startedAt) + wait : 0, (this.startedAt ?? 0) + 20_000);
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
    await Promise.all([this.settled(), this.pdf.close()]);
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
        this.offline = unreachable(state) ? this.offline + Number(trigger === 'schedule') : 0;
        try { this.store.saveRun(state); } catch { /* The next start marks the unfinished search as stopped. */ }
      }
    })();
    return structuredClone(state);
  }
  cancelSearch() { this.active?.controller.abort(); }

  private async search(run: SearchRun, start: Scope, ai: Ai | undefined, signal: AbortSignal) {
    const settings = this.store.settings();
    const step = (name: PipelineStep) => { signal.throwIfAborted(); run.step = name; this.store.saveRun(run); };
    const note = (text: string) => { if (!run.notes.includes(text)) run.notes.push(text); this.store.saveRun(run); };
    const collected = await this.collect(run, start, settings, signal);
    step('filter');
    const now = this.scope();
    await this.keep(run, collected, typeof now === 'string' ? start : now, settings, signal);
    if (!ai) { note('ChatGPT is not connected, so Karva did not check the jobs against your profile. Connect it in Settings.'); return; }
    for (const text of ai.notes) note(text);

    let stopped = false;
    /** One request to ChatGPT. A failure never fails the search; a reached limit or refused sign-in ends its AI part. */
    const attempt: Attempt = async work => {
      const { signIns } = this.workspace;
      try { return { value: await work() }; }
      catch (error) {
        signal.throwIfAborted();
        const problem = `${aiProblem(error)}${limitReached(error) && this.store.settings().automatic ? ' Karva continues in the next search.' : ''}`;
        if (turnedAway(error)) { stopped = true; run.aiStopped = problem; this.stoppedAfter = signIns; }
        note(problem);
        return { error };
      }
    };
    const scope = () => { const current = this.scope(); if (typeof current !== 'string') return current; note(current); return undefined; };
    const part: AiWork = { run, ai, settings, signal, attempt, stopped: () => stopped, note, scope };
    const usage = this.store.usage(berlinDay(this.now())), ready = scope();
    if (ready && settings.scoutDaily && (!usage.scouted || usage.scoutFailed && run.trigger === 'user')) {
      step('scout');
      const mark = (scouted: boolean, scoutFailed?: boolean) => this.store.saveUsage({ ...this.store.usage(berlinDay(this.now())), scouted, scoutFailed });
      mark(true);
      try {
        const result = await attempt(() => runScout(ai.scout.ask, { facts: ready.facts, tracks: ready.tracks, companies: this.store.companies.all(), leads: this.store.leads.all(), signal, fetch: this.options.fetch, now: this.now() }));
        if ('value' in result) run.leads = this.addLeads(result.value);
        // Without an answer nothing was used. Another failure is tried again only when the user asks, not every hour.
        else { const used = !stopped && !(result.error instanceof Refusal); mark(used, used); }
      } catch (error) { mark(false); throw error; }
    }
    if (!stopped) { step('match'); await this.matchBatch(part); }
    if (!stopped) { step('write'); await this.writeBest(part); }
  }

  private async collect(run: SearchRun, { tracks }: Scope, settings: JobSettings, signal: AbortSignal): Promise<Collected & { jooble?: string }> {
    const companies = this.store.companies.all().filter(company => company.enabled), jooble = this.joobleKey(), asked = Date.parse(this.store.joobleAt() ?? '');
    const waits = Math.abs(this.now().getTime() - asked) < joobleHours * hour;
    const result = await bounded(signal, 9 * minute, limited => collect({
      settings, tracks, companies, signal: limited, now: this.now(), cache: this.store.pages(this.now()), finished: this.finished, fetch: this.options.fetch, feeds: this.options.feeds, adzuna: this.adzunaKeys(), ...(waits ? {} : { jooble }),
    })).catch(error => {
      signal.throwIfAborted();
      throw error instanceof AppError ? error : new AppError(502, 'The job sources did not answer in time. Try again later.');
    });
    signal.throwIfAborted();
    run.sources = result.reports; run.found = result.postings.length;
    if (!result.reports.length) {
      const { sources } = settings, on = sources.arbeitnow || sources.himalayas || (sources.adzuna && this.adzunaKeys()) || (sources.jooble && jooble) || (sources.companies && companies.length);
      if (!on) run.notes.push('All job sources are switched off. Switch on at least one in Settings.');
    } else if (result.reports.every(report => report.status === 'failed')) {
      // Probably this computer is offline, so career sites that did not answer are not treated as read. One that refused has answered.
      this.store.transaction(() => this.saveChecks(result.companies.filter(company => company.provider !== 'feed' || company.pausedUntil)));
      this.finished.clear();
      throw new AppError(502, 'No job source answered. Check your internet connection and try again.');
    }
    if (result.left) run.notes.push(`${result.left} career ${result.left === 1 ? 'site was' : 'sites were'} not read yet, because Karva reads them slowly. It continues with ${result.left === 1 ? 'it' : 'them'} in the next search.`);
    if (result.later) run.notes.push(`${result.later} career ${result.later === 1 ? 'site was' : 'sites were'} last read for your earlier search tracks. Karva reads ${result.later === 1 ? 'it' : 'them'} for the new ones when ${result.later === 1 ? 'its' : 'their'} waiting time of 6 to 12 hours is over.`);
    const { waiting } = result, more = waiting.length - 3;
    if (waiting.reduce((sum, site) => sum + site.pages, 0) >= manyPages) run.notes.push(`Karva opens job pages slowly, the best fitting ones first. More pages follow in later searches: ${waiting.slice(0, 3).map(site => `${site.pages} of ${site.name}`).join(', ')}${more > 0 ? ` and some of ${more} more ${more === 1 ? 'site' : 'sites'}` : ''}.`);
    return { ...result, jooble };
  }
  /** The user may have paused or removed a company meanwhile; only the result of the check is taken over. */
  private saveChecks(companies: Company[]) {
    for (const { id, checkedAt, checkedFor, openJobs, error, pausedUntil, retry, partial } of companies) {
      const company = this.store.companies.get(id);
      if (company) this.store.companies.save({ ...company, checkedAt, checkedFor, openJobs, error, pausedUntil, retry, partial });
    }
  }

  /** Stores new relevant postings; a posting already known keeps everything the user did with it. */
  private async keep(run: SearchRun, { postings, companies, unread, jooble }: Collected & { jooble?: string }, { tracks }: Scope, settings: JobSettings, signal: AbortSignal) {
    const now = this.now(), at = now.toISOString(), maxAgeDays = settings.maxAgeDays;
    let count = 0, old = 0;
    // Thousands of postings take a while; the interface must stay responsive.
    const pause = async () => { if (++count % 50 === 0) { await breathe(); signal.throwIfAborted(); } };
    // Age only hides new postings: a stored one that got older still belongs to its track.
    const fits = (posting: Posting) => relevance({ ...posting, postedAt: undefined }, tracks, { maxAgeDays, now });
    // Tracks may have changed since a job was stored, so jobs nobody touched are sorted again.
    const sorted = new Map<string, ReturnType<typeof relevance>>();
    for (const job of this.store.jobs()) if (job.stage === 'new' && !addedByHand(job)) { await pause(); sorted.set(job.id, relevance(job, tracks, { maxAgeDays, now }) ?? fits(job)); }
    const checked: { posting: Posting; key: string; fit: ReturnType<typeof relevance> }[] = [];
    for (const posting of postings) {
      await pause();
      if (!webAddress.test(posting.url)) continue;
      const fit = relevance(posting, tracks, { maxAgeDays, now });
      if (!fit && !posting.companyId && Date.parse(posting.postedAt ?? '') < now.getTime() - maxAgeDays * 24 * hour && fits(posting)) old++;
      checked.push({ posting, key: jobKey(posting), fit });
    }
    // A feed reports as its group, while its postings carry the name of the site.
    const groups = new Map<string, string>((this.options.feeds?.list ?? knownFeeds).map(feed => [feed.name, feedReports[feed.group]]));
    const listed = ({ source, sourceId }: Posting) => this.store.findJob({ key: '', source, sourceId })?.sourceId === sourceId;
    const twins = languageTwins(checked, ({ posting, fit }) => listed(posting) ? 1000 : fit?.score ?? -1);
    const online = new Set(checked.map(({ posting }) => `${posting.source}|${posting.sourceId}`));
    this.store.transaction(() => {
      // Together with the jobs: a site that counts as read without them would hide its jobs until the next reading.
      this.saveChecks(companies);
      // A key saved during the search has not been used yet.
      if (jooble === this.joobleKey() && run.sources.some(report => report.source === 'jooble' && report.status === 'ok')) this.store.saveJoobleAt(at);
      for (const [id, fit] of sorted) { const job = this.store.job(id); if (job?.stage === 'new') this.store.saveJob({ ...job, trackIds: fit?.trackIds ?? [], relevance: fit?.score ?? 0 }); }
      for (const item of checked) {
        const { posting, key, fit } = item;
        if (twins.has(item) && !listed(posting)) continue;
        const known = this.store.findJob({ key, source: posting.source, sourceId: posting.sourceId });
        if (fit) { const report = run.sources.find(item => item.source === (groups.get(posting.source) ?? posting.source)); if (report) report.kept++; }
        const gone = !!known && !online.has(`${known.source}|${known.sourceId}`) && !(known.companyId && unread.has(known.companyId));
        if (known && !(fit && anotherOpening(known, posting, gone))) { skipInvalid(() => this.store.saveJob(this.seenAgain(known, posting, fit, at, gone))); continue; }
        if (!fit) continue;
        if (skipInvalid(() => this.store.saveJob({
          id: randomUUID(), key, source: posting.source, sourceId: posting.sourceId, url: posting.url, title: posting.title, company: posting.company, location: posting.location, remote: posting.remote,
          description: posting.description, postedAt: posting.postedAt, closesAt: posting.closesAt, companyId: posting.companyId, foundAt: at, lastSeenAt: at, alsoOn: [], trackIds: fit.trackIds, relevance: fit.score,
          stage: 'new', notes: '', nextAction: '', history: [{ at, message: posting.companyId ? 'Found on the company’s career page.' : `Found on ${posting.source.replace(/^\p{Ll}/u, letter => letter.toUpperCase())}.` }],
        }))) run.added++;
      }
      this.store.prune(now);
      if (old) run.notes.push(`Karva skipped ${old} ${old === 1 ? 'job that fits' : 'jobs that fit'} your tracks, because ${old === 1 ? 'it is' : 'they are'} older than ${maxAgeDays} ${maxAgeDays === 1 ? 'day' : 'days'}.`);
      this.store.saveRun(run);
    });
    this.finished.clear();
  }
  private seenAgain(job: Job, posting: Posting, fit: ReturnType<typeof relevance>, at: string, gone: boolean): Job {
    const seen: Job = { ...job, lastSeenAt: at, ...(fit ? { relevance: fit.score, trackIds: fit.trackIds } : {}) };
    const also = (): Job => posting.url === job.url || job.alsoOn.some(other => other.url === posting.url) ? seen : { ...seen, alsoOn: [...job.alsoOn, { source: posting.source, url: posting.url }].slice(-10) };
    if (posting.source !== job.source) return job.alsoOn.some(other => other.source === posting.source) ? seen : also();
    // Once a posting was checked or the user works with it, its text stays as it was then.
    const untouched = !job.ownText && !job.match && job.stage === 'new' && !this.store.drafts(job.id).length;
    // The same job under a new number: an untouched one moves there, any other keeps its text and gains the new address.
    if (posting.sourceId !== job.sourceId && !(gone && untouched)) return also();
    return { ...seen, sourceId: posting.sourceId, url: posting.url, closesAt: posting.closesAt, ...(untouched ? { description: posting.description, postedAt: posting.postedAt ?? job.postedAt } : {}) };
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
      else this.change(id, () => ({ matchError: 'ChatGPT did not return a usable check for this job. Try again.' }));
    }
    return saved;
  }

  /** New jobs of a paused or removed track wait; jobs the user keeps or pasted always count. */
  private wanted(job: Job, scope: Scope) { return job.stage === 'saved' || job.stage === 'preparing' || (job.stage === 'new' && (addedByHand(job) || job.trackIds.some(id => scope.tracks.some(track => track.id === id)))); }
  /**
   * A company's own page lists only open jobs, so there the last reading decides. Some sites show only their newest hits, so a job may be missing there
   * for two weeks. Anything else not shown for a week is probably filled. A stated deadline ends all of it.
   */
  private online(job: Job) {
    if (job.closesAt && Date.parse(job.closesAt) < this.now().getTime()) return false;
    const company = job.companyId ? this.store.companies.get(job.companyId) : undefined;
    if (company?.enabled && this.store.settings().sources.companies && company.checkedAt && !company.error && !company.partial) return job.lastSeenAt >= company.checkedAt;
    return job.lastSeenAt >= new Date(this.now().getTime() - (company?.partial ? 14 : 7) * 24 * hour).toISOString();
  }
  /** The next search checks this job, for the first time or again because the profile changed. */
  private due(job: Job, scope: Scope) { return job.match?.profileKey !== scope.key && this.wanted(job, scope) && (job.stage !== 'new' || this.online(job)); }
  private async matchBatch({ run, ai, settings, signal, attempt, stopped, note, scope: current }: AiWork) {
    const tried = new Set<string>();
    const waiting = (scope: Scope) => this.store.jobs().filter(job => this.due(job, scope) && !tried.has(job.id) && !this.working.has(job.id))
      // Failed ones go last, so one unreadable posting cannot use up every day's limit.
      .sort((a, b) => Number(!!a.matchError) - Number(!!b.matchError) || Number(b.stage !== 'new') - Number(a.stage !== 'new') || b.relevance - a.relevance || (b.postedAt ?? '').localeCompare(a.postedAt ?? ''));
    let failures = 0, scope = current();
    while (scope && this.left('matches') > 0 && failures < 2 && !stopped()) {
      signal.throwIfAborted();
      const { facts, tracks, key } = scope, group = waiting(scope).slice(0, Math.min(4, this.left('matches')));
      if (!group.length) break;
      const ids = group.map(job => job.id);
      for (const id of ids) { tried.add(id); this.working.set(id, 'matching'); }
      this.spend('matches', ids.length);
      try {
        const result = await attempt(() => matchJobs(ai.match.ask, { facts, jobs: group, tracks, model: ai.match.model, signal, now: this.now() }));
        signal.throwIfAborted();
        scope = current();
        if ('value' in result) {
          const saved = this.saveMatches(ids, result.value);
          // The user accepted another profile meanwhile, so these jobs are checked again with it.
          if (scope && scope.key !== key) for (const id of ids) tried.delete(id); else run.matched += saved;
          this.store.saveRun(run);
        } else if (stopped()) this.spend('matches', -ids.length);
        else {
          const refused = result.error instanceof Refusal;
          if (refused) this.spend('matches', -ids.length);
          failures += refused ? 2 : 1;
          for (const id of ids) this.change(id, () => ({ matchError: aiProblem(result.error) }));
        }
      } finally { for (const id of ids) this.working.delete(id); }
    }
    const rest = scope ? waiting(scope).length : 0;
    if (rest && !stopped() && failures < 2) note(settings.matchesPerDay ? `Today’s limit of ${settings.matchesPerDay} checks is used. ${rest} more ${rest === 1 ? 'job is' : 'jobs are'} waiting for tomorrow.` : 'Job checks are switched off in Settings.');
  }

  private async writeBest({ run, ai, settings, signal, attempt, stopped, note, scope: current }: AiWork) {
    let refused = 0;
    while (settings.draftsPerDay && this.left('drafts') > 0 && !stopped()) {
      signal.throwIfAborted();
      const scope = current(), drafts = this.store.currentDrafts();
      if (!scope) return;
      const job = this.store.jobs().filter(job => job.stage === 'new' && this.wanted(job, scope) && job.match?.verdict === 'apply' && job.match.profileKey === scope.key && !drafts.has(job.id) && !this.working.has(job.id) && !this.unwritable.has(job.id))
        .sort((a, b) => b.match!.score - a.match!.score || b.relevance - a.relevance)[0];
      if (!job) return;
      this.working.set(job.id, 'writing');
      this.spend('drafts', 1);
      try {
        const result = await attempt(() => this.write(ai, job, {}, signal));
        if ('value' in result) { if (result.value.uncheckedReason) note(result.value.uncheckedReason); run.drafted++; this.store.saveRun(run); this.change(job.id, () => ({}), 'Karva wrote a CV and cover letter for you to check.'); }
        else if (stopped()) this.spend('drafts', -1);
        else if (result.error instanceof Refusal) {
          // Only this posting may be the reason, so another job is tried before the model is to blame.
          this.spend('drafts', -1); this.unwritable.add(job.id);
          this.change(job.id, () => ({}), `The documents could not be written. ${aiProblem(result.error)}`);
          note(`ChatGPT refused to write the documents for “${job.title}” at ${job.company || job.source}.`);
          if (++refused > 1) return;
        } else { this.unwritable.add(job.id); this.change(job.id, () => ({}), `The documents could not be written. ${aiProblem(result.error)}`); }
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
    const written = await writeDraft(ai.write.ask, { checker: ai.check.ask, facts, paragraphs: await cvParagraphs(original), job, prompts, language, signal });
    signal.throwIfAborted();
    const at = this.stamp();
    return this.store.saveDraft({
      ...written, id: randomUUID(), jobId: job.id, revision: 0, createdAt: at, updatedAt: at, language, model: ai.write.model, ...(written.uncheckedByAi ? {} : { checkerModel: ai.check.model }), documentId: profile.documentId, profileKey: profileKey(facts),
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
    const limit = kind === 'matching' ? 'matches' : 'drafts', closed = this.closing.signal;
    this.tasks = this.tasks.then(async () => {
      let spent = 0;
      try { closed.throwIfAborted(); this.spend(limit, spent = 1); await work(ai, closed); }
      catch (error) {
        if (closed.aborted || turnedAway(error) || error instanceof Refusal) this.spend(limit, -spent);
        if (closed.aborted) this.change(id, () => ({}), `${kind === 'matching' ? 'The check' : 'Writing'} stopped because Karva was closed. Start it again.`);
        else failed(aiProblem(error));
      }
    }).catch(() => {}).finally(() => { this.working.delete(id); this.pending--; });
  }
  requestMatch(id: string) {
    return this.enqueue(id, 'matching', () => {}, async (ai, signal) => {
      const tracks = this.workspace.database.draft()?.tracks.filter(track => track.enabled && track.approved) ?? [];
      this.saveMatches([id], await matchJobs(ai.match.ask, { facts: this.facts(), jobs: [this.requireJob(id)], tracks, model: ai.match.model, signal, now: this.now() }));
    }, message => { this.change(id, () => ({ matchError: message })); });
  }
  requestDraft(id: string, input: unknown) {
    const choice = draftRequestSchema.parse(input);
    if (choice.cvPromptId) this.prompt('cv', choice.cvPromptId);
    if (choice.letterPromptId) this.prompt('letter', choice.letterPromptId);
    return this.enqueue(id, 'writing', () => { if (['new', 'saved'].includes(this.requireJob(id).stage)) this.moveTo(id, 'preparing'); }, async (ai, signal) => {
      await this.write(ai, this.requireJob(id), choice, signal);
      this.unwritable.delete(id);
      this.change(id, () => ({}), 'Karva wrote a CV and cover letter for you to check.');
    }, message => { this.change(id, () => ({}), `The documents could not be written. ${message}`); });
  }
  private moveTo(id: string, stage: Stage, changes: Partial<Job> = {}) {
    const job = this.requireJob(id);
    if (job.stage === stage) return this.change(id, () => changes)!;
    // Moving back from a later step keeps the day of the application; applying again after more work gets a new one.
    const applied = stage === 'applied' && (!job.appliedAt || !afterApplying.includes(job.stage));
    // Straight back after a wrong click is a correction, not a second application.
    const [before, last] = moves(job).slice(-2), corrected = job.appliedAt && last && this.now().getTime() - Date.parse(last.at) < 10 * minute
      && (['applied', ...afterApplying] as Stage[]).some(from => before.message === movedTo(from));
    return this.store.transaction(() => {
      if (applied) {
        const sent = this.store.drafts(id).find(draft => draft.approvedAt);
        if (sent && !sent.submittedAt) this.store.saveDraft({ ...sent, submittedAt: this.stamp() });
      }
      return this.change(id, () => ({ ...(applied && !corrected ? { appliedAt: this.stamp() } : {}), ...changes, stage }), movedTo(stage))!;
    });
  }
  updateJob(id: string, input: unknown): Job {
    const { stage, nextActionAt, ...text } = jobPatchSchema.parse(input);
    const job = this.requireJob(id);
    if (text.appliedAt && text.appliedAt > berlinDay(this.now())) throw new AppError(400, 'The application date cannot be in the future.');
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
      const plain = (text: string) => text.replace(/\s+/g, ' ').trim(), replaced = plain(known.description) !== plain(pasted.description);
      if (replaced && this.working.has(known.id)) throw new AppError(409, 'Karva is working on this job right now. Add the text again in a moment.');
      if (pasted.url && pasted.url !== known.url && !known.alsoOn.some(other => other.url === pasted.url)) this.change(known.id, job => ({ alsoOn: [...job.alsoOn, { source, url: pasted.url }] }));
      // The pasted text is usually the complete one. The old check quotes the old text, so it goes too; drafts keep their own content.
      if (replaced) this.change(known.id, () => ({ description: pasted.description, ownText: true, match: undefined, matchError: undefined }), 'You replaced the job text.');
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
  /** The user changed the facts after this version was written. What was sent stays as it was. */
  private isStale(draft: Draft) { return !draft.submittedAt && draft.profileKey !== profileKey(this.facts()); }
  /** Checks an unapproved version again when the facts changed, so a fact taken back also shows up here. */
  private refreshed(draft: Draft): Draft {
    const job = this.store.job(draft.jobId);
    return job && !draft.approvedAt && this.isStale(draft) ? { ...draft, issues: recheck(draft, draft, this.facts(), job) } : draft;
  }
  draft(id: string) { return this.refreshed(this.requireDraft(id)); }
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
    const facts = this.facts(), issues = recheck(draft, { cvEdits, letter }, facts, this.requireJob(draft.jobId));
    const at = this.stamp(), { approvedAt, submittedAt: _, sender: __, ...content } = draft;
    // An approved version stays exactly as it was approved; editing it starts a new one.
    return this.store.saveDraft({ ...content, ...(approvedAt ? { id: randomUUID(), revision: 0, createdAt: at } : { revision: draft.revision + 1 }), updatedAt: at, profileKey: profileKey(facts), cvEdits, letter, issues });
  }
  approveDraft(id: string, input: unknown): Draft {
    const { revision, confirm } = z.object({ revision: z.number().int().nonnegative(), confirm: z.boolean().optional() }).parse(input), draft = this.currentDraft(id, revision);
    if (draft.approvedAt) return draft;
    if (this.isStale(draft) && !confirm) throw new AppError(409, 'Your profile changed after these documents were written. Read them again, then confirm that you want to approve them.');
    const facts = this.facts();
    const approved = this.store.saveDraft({ ...this.refreshed(draft), profileKey: profileKey(facts), sender: senderDetails(facts), approvedAt: this.stamp() });
    this.change(draft.jobId, () => ({}), 'You approved the CV and cover letter.');
    return approved;
  }
  async download(id: string, kind: PromptKind, type: 'docx' | 'pdf' = 'docx'): Promise<{ file: Buffer; disposition: string }> {
    const draft = this.requireDraft(id);
    if (!draft.approvedAt) throw new AppError(409, 'Check and approve these documents before downloading them.');
    if (type === 'docx') return this.wordFile(draft, draft.approvedAt, kind);
    const { letter, cvEdits, approvedAt } = draft, { file, disposition } = await this.wordFile(draft, approvedAt, kind, 'pdf');
    const pdf = await this.pdf.make({
      id, revision: draft.revision, kind, docx: file,
      expected: kind === 'cv' ? cvEdits.filter(edit => edit.action === 'rewrite').map(edit => edit.text) : [letter.subject, letter.greeting, ...letter.paragraphs.map(paragraph => paragraph.text)],
    });
    // What was sent stays, and so does the version that would be sent next. Any other file can be made again.
    await this.pdf.prune(other => { const known = this.store.draft(other); return !!known && (!!known.submittedAt || this.store.drafts(known.jobId).find(version => version.approvedAt)?.id === other); });
    return { file: pdf, disposition };
  }
  private async wordFile(draft: Draft, approvedAt: string, kind: PromptKind, type?: 'pdf'): Promise<{ file: Buffer; disposition: string }> {
    const job = this.requireJob(draft.jobId), { name, contact } = draft.sender ?? senderDetails(this.facts());
    const disposition = attachment([name, job.company, kind === 'cv' ? 'CV' : draft.language === 'German' ? 'Anschreiben' : 'Cover letter'], type);
    // Sender and date are from the approval, so the same version always gives the same letter.
    if (kind === 'letter') return { disposition, file: letterDocx({ letter: draft.letter, language: draft.language, name, contact, company: job.company, date: new Date(approvedAt) }) };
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
  private adzunaKeys() { const { adzunaAppId: appId, adzunaAppKey: appKey } = this.keys; return appId && appKey ? { appId, appKey } : this.options.adzuna; }
  private joobleKey() { return this.keys.joobleKey ?? this.options.jooble; }
  private keysReady(): SourceKeysReady { return { adzunaReady: !!this.adzunaKeys(), joobleReady: !!this.joobleKey() }; }
  /** Stores the user's own keys in a private file. They never leave the server again; the interface only learns whether they are there. */
  saveKeys(input: unknown): Promise<SourceKeysReady> {
    const given = keysInputSchema.parse(input);
    const save = this.savingKeys.catch(() => {}).then(async () => {
      const next: Record<string, string | undefined> = { ...this.keys, ...Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined)) };
      // One half of the Adzuna pair is useless alone, so removing one removes both.
      if (given.adzunaAppId === '' || given.adzunaAppKey === '') next.adzunaAppId = next.adzunaAppKey = undefined;
      if (!next.joobleKey) next.joobleKey = undefined;
      if (!next.adzunaAppId !== !next.adzunaAppKey) throw new AppError(400, 'Adzuna needs both: the app ID and the app key.');
      for (const [name, label, schema] of [['adzunaAppId', 'Adzuna app ID', adzunaAppId], ['adzunaAppKey', 'Adzuna app key', adzunaAppKey], ['joobleKey', 'Jooble key', joobleKey]] as const) {
        if (next[name] && !schema.safeParse(next[name]).success) throw new AppError(400, `This does not look like ${label.startsWith('A') ? 'an' : 'a'} ${label}. Copy it again.`);
      }
      const keys = storedKeysSchema.parse(next);
      await writeJson(keyFile, keys, this.workspace.dir);
      if (keys.joobleKey !== this.keys.joobleKey) this.store.saveJoobleAt('');
      this.keys = keys;
      return this.keysReady();
    });
    this.savingKeys = save;
    return save;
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
    if (!prompt) throw new AppError(400, 'This writing prompt no longer exists. Choose another one.');
    return prompt;
  }
  private requirePrompt(id: string) { const prompt = this.prompts().find(item => item.id === id); if (!prompt) throw new AppError(404, 'This writing prompt no longer exists.'); return prompt; }
  private ownPrompt(id: string) { const prompt = this.requirePrompt(id); if (prompt.builtin) throw new AppError(400, 'Karva’s own writing prompts cannot be changed. Make a copy and edit that.'); return prompt; }
  addPrompt(input: unknown): WritingPrompt {
    const prompt = { ...promptInputSchema.parse(input), id: randomUUID() }, { custom, defaults } = this.store.prompts();
    if (custom.length >= 30) throw new AppError(400, 'You have 30 writing prompts. Delete one before adding another.');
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
    this.noticeReconnect();
    const key = profileKey(this.facts()), scope = this.scope(), settings = this.store.settings(), drafts = this.store.currentDrafts(), usage = this.store.usage(berlinDay(this.now()));
    const jobs = this.store.jobs().map((stored): JobSummary => {
      const { description: _description, history: _history, match, ...job } = stored, draft = drafts.get(job.id);
      return {
        ...job,
        ...(match ? { match: { score: match.score, verdict: match.verdict, summary: match.summary, stale: match.profileKey !== key, recheck: typeof scope !== 'string' && this.due(stored, scope), gaps: match.requirements.filter(item => item.status === 'gap').length } } : {}),
        ...(draft ? { draft: { id: draft.id, approved: !!draft.approvedAt, issues: draft.issues.length } } : {}),
      };
    });
    const blocked = typeof scope === 'string' ? scope : undefined;
    return {
      jobs, run: this.lastRun(), settings, companies: this.store.companies.all(), leads: this.store.leads.all(), prompts: this.prompts(),
      working: Object.fromEntries(this.working), usedToday: { matches: usage.matches, drafts: usage.drafts }, ...this.keysReady(), pdfReady: this.pdf.ready, blocked,
      ...(settings.automatic && this.startedAt !== undefined && !blocked && !this.active ? { nextSearchAt: new Date(Math.max(this.nextSearch(), this.now().getTime())).toISOString() } : {}),
    };
  }
  private cv(id: string) {
    const known = this.cvs.get(id);
    if (known) return known;
    const original = this.workspace.database.original(id);
    // A file Karva cannot take apart simply has no check; the page around it still works.
    const read = original ? Promise.all([cvParagraphs(original), cvStructure(original)]).then(([paragraphs, structure]) => ({ paragraphs, structure }), () => undefined) : Promise.resolve(undefined);
    this.cvs.set(id, read);
    if (this.cvs.size > 3) this.cvs.delete(this.cvs.keys().next().value!);
    return read;
  }
  /** Everything a job page shows, with the CV check. */
  async view(id: string): Promise<JobDetail> {
    this.requireJob(id);
    const { database } = this.workspace, documentId = this.store.drafts(id)[0]?.documentId ?? database.accepted()?.documentId ?? database.document()?.id;
    const cv = documentId ? await this.cv(documentId) : undefined, detail = this.detail(id), { job, draft } = detail;
    if (!cv || draft && draft.documentId !== documentId) return detail;
    const pdf = draft && await this.pdf.pages(draft.id, draft.revision);
    return { ...detail, check: cvCheck({ job, ...cv, edits: draft?.cvEdits, facts: shareableFacts(this.facts()), pdf }) };
  }
  detail(id: string): JobDetail {
    const job = this.requireJob(id), facts = this.facts(), versions = this.store.drafts(id), current = versions[0];
    return {
      job, stale: !!job.match && job.match.profileKey !== profileKey(facts), ...(current ? { draft: this.refreshed(current), draftStale: this.isStale(current) } : {}),
      draftVersions: versions.map(draft => ({ id: draft.id, createdAt: draft.createdAt, approved: !!draft.approvedAt, submitted: !!draft.submittedAt, prompts: `${draft.prompts.cv.name} · ${draft.prompts.letter.name}` })),
      facts: Object.fromEntries(facts.map(fact => [fact.id, { label: fact.label, value: fact.value }])),
    };
  }
}

type Texts = Pick<Draft, 'cvEdits' | 'letter'>;
/** Where a text is now, when nobody changed it: removing a paragraph moves the ones after it. */
function samePlace(where: string, before: Texts, after: Texts): string | undefined {
  const [area, place] = where.split(':');
  if (area === 'cv') {
    const [old, now] = [before, after].map(texts => texts.cvEdits.find(edit => edit.paragraph === Number(place)));
    return old && now && old.action === now.action && old.text === now.text ? where : undefined;
  }
  if (place === 'subject' || place === 'greeting' || place === 'closing') return before.letter[place] === after.letter[place] ? where : undefined;
  const text = before.letter.paragraphs[Number(place)]?.text;
  if (text === undefined) return undefined;
  const index = after.letter.paragraphs[Number(place)]?.text === text ? Number(place) : after.letter.paragraphs.findIndex(paragraph => paragraph.text === text);
  return index < 0 ? undefined : `letter:${index}`;
}
/** The checker does not read user edits. Its findings stay with every text the user left alone, and elsewhere while the words they are about are still there. */
export function keptFindings(issues: DraftIssue[], cvEdits: CvEdit[], letter: Draft['letter'], before?: Texts): DraftIssue[] {
  const has = (text: string | undefined, quote: string) => !!quote.trim() && !!text?.includes(quote);
  return issues.flatMap(issue => {
    if (issue.by !== 'checker') return [];
    const same = before && samePlace(issue.where, before, { cvEdits, letter });
    if (same) return [{ ...issue, where: same }];
    const [area, place] = issue.where.split(':');
    if (area === 'cv') return has(cvEdits.find(edit => edit.paragraph === Number(place))?.text, issue.quote) ? [issue] : [];
    if (place === 'subject' || place === 'greeting' || place === 'closing') return has(letter[place], issue.quote) ? [issue] : [];
    const index = has(letter.paragraphs[Number(place)]?.text, issue.quote) ? Number(place) : letter.paragraphs.findIndex(paragraph => has(paragraph.text, issue.quote));
    return index < 0 ? [] : [{ ...issue, where: `letter:${index}` }];
  });
}
/** Checks the texts by code against the facts of today. The user vouches for words they typed, so only untouched texts still need a link to a fact. */
function recheck(before: Pick<Draft, 'cvEdits' | 'letter' | 'issues'>, after: Texts, facts: Fact[], job: Job): DraftIssue[] {
  const id = (issue: DraftIssue) => JSON.stringify([issue.where, issue.quote, issue.problem]), ids = new Set(facts.map(fact => fact.id));
  const check = (userEdited: boolean) => checkDraft({ cvEdits: after.cvEdits, letter: after.letter, facts, job, userEdited }), always = new Set(check(true).map(id));
  const earlier = new Set(before.issues.flatMap(issue => { const where = samePlace(issue.where, before, after); return where ? [id({ ...issue, where })] : []; }));
  // Texts that stand on a fact the user has since taken back.
  const unproven = new Set([...before.cvEdits.map(edit => [`cv:${edit.paragraph}`, edit.factIds] as const), ...before.letter.paragraphs.map((paragraph, index) => [`letter:${index}`, paragraph.factIds] as const)]
    .flatMap(([where, factIds]) => factIds.some(factId => !ids.has(factId)) ? samePlace(where, before, after) ?? [] : []));
  return [...check(false).filter(issue => always.has(id(issue)) || earlier.has(id(issue)) || unproven.has(issue.where)), ...keptFindings(before.issues, after.cvEdits, after.letter, before)];
}

const afterApplying: Stage[] = ['interview', 'offer', 'rejected', 'withdrawn'];
const movedTo = (stage: Stage) => `Moved to ${stageNames[stage]}.`;
const moves = (job: Job) => job.history.filter(entry => entry.message.startsWith('Moved to '));
const addedByHand = (job: Job) => job.sourceId === job.id;
/** No source answered at all, which is usually this computer's own connection. */
const unreachable = (run: SearchRun) => run.status === 'failed' && run.sources.length > 0 && run.sources.every(source => source.status === 'failed');
/** The same employer, title and city can still be a second opening: sites also list one job under several numbers, so the text or the time decides. */
function anotherOpening(job: Job, posting: Posting, gone: boolean) {
  if (posting.source !== job.source || posting.sourceId === job.sourceId) return false;
  // Only a posting from after the user's decision is news; a second address of the closed job is not.
  if (gone) return ['dismissed', 'rejected', 'withdrawn'].includes(job.stage) && ![job, ...job.alsoOn].some(known => known.url === posting.url)
    && Date.parse(posting.postedAt ?? '') > Date.parse(moves(job).at(-1)?.at ?? job.postedAt ?? job.foundAt);
  return !sameText(job.description, posting.description);
}
