import type { AiChoice, AiChoices, AiPart, CatalogModel, Thinking } from './jobs/types.ts';

// Shared by the server and the interface: no Node imports here.

export const partNames: Record<AiPart, string> = { cv: 'CV reader', match: 'Job check', scout: 'Scout', write: 'Writer', check: 'Checker' };
export const thinkingNames: Record<Thinking, string> = { auto: 'Automatic', low: 'Low', medium: 'Medium', high: 'High' };
/** Names, not addresses: which models exist is only known from the user's own account. */
export const recommended: Record<AiPart, { name: string; thinking: Thinking }> = {
  cv: { name: 'GPT-6.2 Sol', thinking: 'high' }, match: { name: 'GPT-6.1 Terra', thinking: 'medium' }, scout: { name: 'GPT-6.1 Terra', thinking: 'medium' },
  write: { name: 'GPT-6.2 Sol', thinking: 'high' }, check: { name: 'GPT-6.1 Terra', thinking: 'high' },
};

/** "GPT-6.2 Sol", "gpt-6.2-sol" and "gpt_6_2_sol-2026-11-05" are one model; "gpt-6.2-sol-mini" and "gpt-6.1-sol" are others. */
function identity(text: string) {
  const plain = text.toLowerCase().replace(/[^a-z0-9]+20\d{2}[^a-z0-9]?\d{2}[^a-z0-9]?\d{2}$/, ''), dated = plain !== text.toLowerCase();
  const words = (plain.match(/[a-z]+/g) ?? []).filter(word => !['gpt', 'chatgpt', 'openai', 'latest'].includes(word)).sort();
  return { key: `${plain.match(/\d+/g)?.join('.') ?? ''} ${words.join(' ')}`, dated };
}
/** The model of the account's own list that carries this name; one without a date in its name goes first, then the newest. */
export function findModel(name: string, catalog: CatalogModel[]) {
  const { key } = identity(name);
  return catalog.filter(model => identity(model.slug).key === key || identity(model.name).key === key)
    .sort((a, b) => Number(identity(a.slug).dated) - Number(identity(b.slug).dated) || b.slug.localeCompare(a.slug))[0];
}

export type AiSetup = { main: string; catalog?: CatalogModel[]; choices: AiChoices };
/** What a part really uses. missing: the model it should use, when the account does not have it. */
export type UsedModel = { model: string; name: string; thinking: Thinking; missing?: string; chosen: boolean };
export function resolvePart(part: AiPart, { main, catalog = [], choices }: AiSetup): UsedModel {
  const choice: AiChoice | undefined = choices[part], chosen = !!choice, wanted = choice?.model ?? recommended[part].name, thinking = choice?.thinking ?? recommended[part].thinking;
  const mainModel = { model: main, name: catalog.find(model => model.slug === main)?.name ?? main, chosen };
  if (!wanted) return { ...mainModel, thinking };
  const found = choice ? catalog.find(model => model.slug === wanted) : findModel(wanted, catalog);
  if (found) return { model: found.slug, name: found.name, thinking, chosen };
  // The level was meant for the other model, and the main model may refuse it.
  return { ...mainModel, thinking: 'auto', missing: wanted };
}
/** Only for a model the user chose: a missing recommendation is explained in Settings and needs no message in every search. */
export const unavailableNote = (part: AiPart, { chosen, missing }: UsedModel) => chosen && missing ? `${missing} is not available to your ChatGPT account now, so “${partNames[part]}” used your main model. You can choose another one in Settings.` : undefined;
