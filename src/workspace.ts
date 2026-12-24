import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { withCredentialLock } from './storage.ts';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { WorkspaceDatabase } from './database.ts';
import { AppError, type AnalysisRun, type Extraction, type Workspace, trackSchema } from './domain.ts';
import { readCv, suppliedCv, suppliedCvPreview, confirmedEducation } from './documents.ts';
import { findEvidence } from './evidence.ts';
import { buildProfile, extractProfile } from './profile.ts';
import { refusal } from './ai.ts';
import { resolvePart, unavailableNote } from './ai-parts.ts';
import { AiModels } from './models.ts';
import { CredentialStore, loadCredentials } from './siwc.ts';
import { listModels } from './transport.ts';

const changesSchema = z.object({
  id: z.string().uuid(), revision: z.number().int().nonnegative(),
  facts: z.array(z.object({ id: z.string().uuid(), value: z.string().trim().min(1).max(600), status: z.enum(['pending', 'accepted', 'excluded']) })).max(40),
  tracks: z.array(trackSchema).max(10),
});
const answerSchema = z.object({
  id: z.string().uuid(), revision: z.number().int().nonnegative(),
  question: z.string().min(1).max(400), answer: z.string().trim().max(600),
});
export class WorkspaceService {
  readonly database: WorkspaceDatabase;
  private active?: { run: AnalysisRun; controller: AbortController; done: Promise<void> };
  readonly store: CredentialStore;
  readonly models: AiModels;
  /** Completed sign-ins since start; lets the interface tell a new sign-in from a routine token refresh. */
  signIns = 0;
  /** Set by the job search: stops a scheduled search, or explains why work the user started has to finish first. */
  makeRoom?: () => Promise<void>;
  constructor(readonly dir: string, private analyze = extractProfile, list: typeof listModels = listModels) {
    this.database = new WorkspaceDatabase(dir);
    this.store = new CredentialStore(dir);
    this.models = new AiModels(dir, this.database, () => list(this.store));
  }
  async snapshot(): Promise<Workspace> {
    const credentials = await loadCredentials(this.dir);
    const document = this.database.document();
    const draft = this.database.draft();
    const preview = document && draft?.documentId === document.id ? await suppliedCvPreview(document, this.dir) : undefined;
    const evidencePages: Record<string, number> = {};
    if (preview && draft) {
      for (const fact of draft.facts) {
        if (!fact.evidenceValid || fact.origin === 'confirmation') continue;
        const pages = preview.pages.flatMap((page, index) => findEvidence(page, fact.evidence) ? [index + 1] : []);
        if (pages.length === 1) evidencePages[fact.id] = pages[0];
      }
    }
    return {
      document, draft, accepted: this.database.accepted(), run: this.database.latestRun(), evidencePages,
      connection: { connected: !!credentials, signIns: this.signIns, ...(credentials ? { email: credentials.email, model: credentials.model, expiresAt: credentials.expires_at, analysesThisWeek: this.database.analysesThisWeek() } : {}) },
      suppliedCvAvailable: !!(await suppliedCv(this.dir)),
    };
  }
  async importCv(buffer: Buffer, filename: string) {
    if (this.active) throw new AppError(409, 'Wait for analysis to finish, or cancel it before importing another CV.');
    // Parse before writing: invalid uploads cannot displace an existing document or draft.
    const document = await readCv(buffer, filename);
    await this.makeRoom?.();
    if (this.active) throw new AppError(409, 'Wait for analysis to finish, or cancel it before importing another CV.');
    this.database.addDocument(document, buffer);
    return document;
  }
  async startAnalysis() {
    if (this.active) throw new AppError(409, 'An analysis is already running.');
    if (!this.database.document()) throw new AppError(400, 'Import your CV first.');
    const setup = await this.models.current();
    if (!setup) throw new AppError(400, 'Connect ChatGPT and choose a model in Settings first.');
    const ai = resolvePart('cv', setup), note = unavailableNote('cv', ai), limit = ai.thinking === 'high' ? 300_000 : 120_000;
    // Last, so that nothing else can start between this and marking the analysis as running.
    await this.makeRoom?.();
    if (this.active) throw new AppError(409, 'An analysis is already running.');
    // Read only now: another CV may have been imported while this waited.
    const document = this.database.document();
    if (!document) throw new AppError(400, 'Import your CV first.');
    const run: AnalysisRun = {
      id: randomUUID(), documentId: document.id, status: 'running', stage: 'reading', model: ai.model,
      createdAt: new Date().toISOString(), events: [{ at: new Date().toISOString(), message: 'CV text read locally. Original document kept unchanged.' }, ...(note ? [{ at: new Date().toISOString(), message: note }] : [])],
    };
    const controller = new AbortController();
    const active = { run, controller, done: Promise.resolve() };
    this.active = active;
    this.database.saveRun(run);
    active.done = (async () => {
      const timeout = setTimeout(() => controller.abort(new Error('Analysis timed out. Try again.')), limit);
      const activity = (stage: AnalysisRun['stage'], message: string) => {
        run.stage = stage; run.events.push({ at: new Date().toISOString(), message }); this.database.saveRun(run);
      };
      try {
        const confirmation = await confirmedEducation(document, this.dir);
        activity('analyzing', 'ChatGPT is mapping experience and suggesting search tracks.');
        let received = false;
        const extraction: Extraction = await this.analyze({ document, model: ai.model, thinking: ai.thinking, store: this.store, signal: controller.signal, confirmation,
          onActivity: () => { if (!received) { received = true; activity('analyzing', 'Receiving structured profile suggestions from ChatGPT.'); } },
        });
        controller.signal.throwIfAborted();
        activity('checking', 'Checking quoted evidence against the CV and applying your confirmations.');
        const profile = buildProfile(extraction, document, confirmation);
        this.database.saveDraft(profile);
        const unverified = profile.facts.filter(fact => !fact.evidenceValid).length;
        activity('ready', `${profile.facts.length} facts and ${profile.tracks.length} search tracks ready for your review.${unverified ? ` ${unverified} quotes need manual confirmation.` : ''}`);
        run.status = 'completed'; this.database.saveRun(run);
      } catch (error) {
        run.status = controller.signal.aborted ? 'cancelled' : 'failed';
        // Provider diagnostics can contain request data; never return or log raw errors.
        const message = error instanceof Error ? error.message : '', refused = controller.signal.aborted ? undefined : refusal(error, 'cv', ai);
        if (refused) this.models.expire();
        run.error = controller.signal.aborted ? (controller.signal.reason?.message === 'Analysis timed out. Try again.' ? 'Analysis timed out. Try again.' : 'Analysis cancelled. Your previous profile was kept.')
          : refused ? refused.message
          : /HTTP \d{3}/.test(message) ? `ChatGPT could not finish this request (${message.match(/HTTP \d{3}/)![0]}). Check your connection and plan usage, then retry.`
          : 'Analysis could not produce a complete, valid profile. Your previous draft was kept. Please try again.';
        run.events.push({ at: new Date().toISOString(), message: run.error }); this.database.saveRun(run);
      } finally { clearTimeout(timeout); this.active = undefined; }
    })();
    return run;
  }
  async disconnect() {
    if (this.active) throw new AppError(409, 'Wait for analysis to finish before disconnecting.');
    await this.makeRoom?.();
    await this.store.settled();
    await withCredentialLock(async () => {
      await unlink(join(this.dir, 'credentials.json')).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
    }, this.dir);
    // The next account may have other models.
    this.models.forget();
  }
  get analysing() { return !!this.active; }
  cancelAnalysis() { this.active?.controller.abort(); }
  async waitForAnalysis() { await this.active?.done; }
  updateDraft(input: unknown) {
    if (this.active) throw new AppError(409, 'Wait for analysis to finish before editing the draft.');
    const changes = changesSchema.parse(input);
    const current = this.database.draft();
    if (!current || current.id !== changes.id) throw new AppError(404, 'Profile draft not found.');
    if (changes.facts.length !== current.facts.length || new Set(changes.facts.map(fact => fact.id)).size !== current.facts.length) throw new AppError(400, 'Every existing fact must be reviewed once.');
    const facts = current.facts.map(fact => {
      const change = changes.facts.find(item => item.id === fact.id);
      if (!change) throw new AppError(400, 'A fact is missing from this review.');
      // An edited value replaces the model's structured fields, which would otherwise describe the old value.
      // Incoming values are trimmed, so stored whitespace alone must not turn a model claim into a user edit.
      if (fact.value.trim() === change.value) return { ...fact, status: change.status };
      // An answer stays the user's own statement; its new wording is also its evidence.
      if (fact.category === 'answer') return { ...fact, value: change.value, evidence: change.value, status: change.status };
      return { ...fact, value: change.value, status: change.status, origin: 'user' as const, fields: undefined };
    });
    if (new Set(changes.tracks.map(track => track.id)).size !== changes.tracks.length || changes.tracks.some(track => track.evidenceFactIds.some(id => !facts.some(fact => fact.id === id)))) throw new AppError(400, 'Search tracks contain duplicate or unknown evidence references.');
    const updated = { ...current, facts, tracks: changes.tracks, revision: current.revision + 1 };
    this.database.saveDraft(updated, changes.revision);
    return updated;
  }
  /** Stores an answer to a review question as a confirmed fact; an empty answer only dismisses the question. */
  answerQuestion(input: unknown) {
    if (this.active) throw new AppError(409, 'Wait for analysis to finish before editing the draft.');
    const { id, revision, question, answer } = answerSchema.parse(input);
    const current = this.database.draft();
    if (!current || current.id !== id) throw new AppError(404, 'Profile draft not found.');
    if (!current.questions.includes(question)) throw new AppError(404, 'This question was already answered.');
    if (answer && current.facts.length >= 40) throw new AppError(400, 'This profile already holds the maximum number of facts.');
    const facts = answer ? [...current.facts, {
      id: randomUUID(), label: question, category: 'answer' as const, value: answer, originalValue: answer,
      origin: 'confirmation' as const, status: 'accepted' as const, evidence: answer, evidenceValid: true,
    }] : current.facts;
    const updated = { ...current, facts, questions: current.questions.filter(item => item !== question), revision: current.revision + 1 };
    this.database.saveDraft(updated, revision);
    return updated;
  }
  async close() { this.cancelAnalysis(); await this.waitForAnalysis(); await this.store.settled(); this.database.close(); }
}
