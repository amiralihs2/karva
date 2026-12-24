import { z } from 'zod';
import { safeAiError } from './ai.ts';
import type { AiSetup } from './ai-parts.ts';
import type { WorkspaceDatabase } from './database.ts';
import { AppError } from './domain.ts';
import { aiChoicesSchema, type AiChoices, type AiModelsView, type CatalogModel } from './jobs/types.ts';
import { loadCredentials } from './siwc.ts';

const minute = 60_000;
const catalogSchema = z.object({ at: z.number(), models: z.array(z.object({ slug: z.string().min(1), name: z.string().min(1) })).min(1) });
/** Searches live with a list that is up to a day old; in Settings the user expects the current one. */
const searchAge = 24 * 60 * minute, settingsAge = 10 * minute, retryAfter = minute;

/** Which model each part uses, and the list of models of the user's own account. */
export class AiModels {
  private pending?: Promise<CatalogModel[]>;
  private failure?: { at: number; message: string };
  private account = 0;
  constructor(private readonly dir: string, private readonly database: WorkspaceDatabase, private readonly list: () => Promise<{ slug: string; display_name?: string }[]>, private readonly now: () => number = Date.now) {}

  private state<T>(key: string, schema: z.ZodType<T>) { try { return schema.safeParse(this.database.getState(key)).data; } catch { return undefined; } }
  choices(): AiChoices { return this.state('aiModels', aiChoicesSchema) ?? {}; }
  private stored() { return this.state('aiCatalog', catalogSchema); }
  /** The next use reads the list again, but the old one still helps when that fails. An answer still on its way may be older than this, so it is not kept. */
  expire() { const stored = this.stored(); this.account++; this.pending = undefined; this.failure = undefined; if (stored) this.database.setState('aiCatalog', { ...stored, at: 0 }); }
  forget() { this.account++; this.pending = undefined; this.failure = undefined; this.database.setState('aiCatalog', null); }

  private read() {
    const { account } = this;
    const request: Promise<CatalogModel[]> = this.list().then(models => {
      const catalog = catalogSchema.parse({ at: this.now(), models: models.map(({ slug, display_name }) => ({ slug, name: display_name || slug })) });
      if (account === this.account) { this.database.setState('aiCatalog', catalog); this.failure = undefined; }
      return catalog.models;
    }).catch(error => {
      if (account === this.account) this.failure = { at: this.now(), message: /token request failed/.test(String(error)) ? safeAiError(new Error('HTTP 401')) : /HTTP (?:401|403|429)/.test(String(error)) ? safeAiError(error) : 'Karva could not read the list of models from ChatGPT. Open this page again in a moment.' };
      throw error;
    }).finally(() => { if (this.pending === request) this.pending = undefined; });
    return this.pending = request;
  }
  /** Falls back to an older list; undefined when there never was one. */
  private async catalog(maxAge: number) {
    const stored = this.stored(), now = this.now();
    if (stored && now - stored.at < maxAge && stored.at <= now) return stored.models;
    // Without a network, a search must not wait for this again and again.
    if (maxAge === searchAge && this.failure && now - this.failure.at < retryAfter) return stored?.models;
    return (this.pending ?? this.read()).catch(() => stored?.models);
  }

  /** What the AI parts work with; undefined until ChatGPT is connected and has a main model. */
  async current(): Promise<AiSetup | undefined> {
    const credentials = await loadCredentials(this.dir);
    return credentials?.model ? { main: credentials.model, catalog: await this.catalog(searchAge), choices: this.choices() } : undefined;
  }
  async view(): Promise<AiModelsView> {
    const catalog = await loadCredentials(this.dir) ? await this.catalog(settingsAge) ?? [] : [];
    return { choices: this.choices(), catalog, ...(this.failure ? { problem: this.failure.message } : {}) };
  }
  async requireAvailable(models: string[]) {
    if (!await loadCredentials(this.dir)) throw new AppError(400, 'Connect ChatGPT first.');
    const catalog = await this.catalog(settingsAge);
    if (!catalog) throw new AppError(502, this.failure?.message ?? 'Karva could not read the list of models from ChatGPT. Try again later.');
    if (models.some(slug => !catalog.some(model => model.slug === slug))) throw new AppError(400, 'Choose a model available to your account.');
  }
  async save(input: unknown): Promise<AiModelsView> {
    const { choices } = z.object({ choices: aiChoicesSchema }).parse(input), before = Object.values(this.choices()).map(choice => choice.model);
    // A model that disappeared may stay chosen while the user changes something else.
    const added = Object.values(choices).map(choice => choice.model).filter(model => model && !before.includes(model));
    if (added.length) await this.requireAvailable(added);
    this.database.setState('aiModels', choices);
    return this.view();
  }
}
