import { ChevronDown, LoaderCircle } from 'lucide-react';
import { partNames, recommended, resolvePart, thinkingNames } from '../../src/ai-parts.ts';
import { aiParts, thinkingLevels, type AiChoice, type AiChoices, type AiModelsView, type AiPart, type Thinking } from '../../src/jobs/types.ts';
import { api } from '../api.ts';
import { useUnsaved } from '../unsaved.ts';
import { useEdit, type JobsController } from '../useJobs.ts';
import { Notice } from './Primitives.tsx';

const work: Record<AiPart, string> = {
  cv: 'Reads your CV and finds the facts', match: 'Compares a job with your profile', scout: 'Looks for companies and posts on the web',
  write: 'Writes your CV version and the letter', check: 'Reads the texts again and looks for mistakes',
};
const joined = (names: string[]) => new Intl.ListFormat('en-GB').format(names);

/** One row per AI part. Rows the user never touched follow the recommendation, so only touched ones are saved. */
export function AiModels({ view, main, disabled, jobs, onSaved }: { view?: AiModelsView; main: string; disabled: boolean; jobs: JobsController; onSaved: (view: AiModelsView) => void }) {
  const choices = view?.choices ?? {}, catalog = view?.catalog ?? [], ready = !!view && !!main && catalog.length > 0;
  const form = useEdit<AiChoices>(choices), busy = jobs.busy('ai-models'), error = jobs.error('ai-models');
  useUnsaved(form.dirty);
  const save = async (next: AiChoices) => {
    const edited = form.value, saved = await jobs.act('ai-models', () => api<AiModelsView>('/ai-models', { method: 'PUT', body: { choices: next } }));
    if (saved) { onSaved(saved); form.saved(edited); }
  };
  if (!ready) return <div className="card"><p className="helper">{disabled ? 'Connect ChatGPT first.' : view && !main ? 'Save a main model first.' : view?.problem ? 'Karva uses your main model for every part until it can read the list of models.' : 'Loading models…'}</p></div>;
  const rows = aiParts.map(part => { const used = resolvePart(part, { main, catalog, choices: form.value }); return { part, used, choice: form.value[part] ?? { model: used.missing ? '' : used.model, thinking: used.thinking } }; });
  const usedBy = (part: AiPart) => rows.find(row => row.part === part)!.used, mainName = catalog.find(model => model.slug === main)?.name ?? main;
  const change = (part: AiPart, choice: AiChoice) => form.set({ ...form.value, [part]: choice });
  const absent = rows.filter(({ used }) => used.missing && !used.chosen), absentNames = [...new Set(absent.map(({ part }) => recommended[part].name))];
  return <div className="card">
    {error ? <Notice tone="error">{error}</Notice> : null}
    {absent.length ? <Notice><strong>Your ChatGPT account does not list {joined(absentNames)}.</strong> Karva recommends {absentNames.length === 1 ? 'it' : 'them'} for {joined(absent.map(({ part }) => partNames[part]))}. Your main model does this work instead, with automatic thinking.</Notice> : null}
    <ul className="ai-parts">{rows.map(({ part, used, choice }) => <li key={part}><div><h3>{partNames[part]}</h3><p className="helper">{work[part]}</p></div>
      <div className="field"><label htmlFor={`ai-model-${part}`}>Model<span className="visually-hidden"> for {partNames[part]}</span></label><div className="select"><select id={`ai-model-${part}`} value={choice.model} disabled={busy} aria-describedby={used.missing && used.chosen ? `ai-missing-${part}` : undefined} onChange={event => change(part, { ...choice, model: event.target.value })}>
        <option value="">Main model ({mainName})</option>{used.missing && used.chosen ? <option value={choice.model}>{choice.model} (not available)</option> : null}{catalog.map(({ slug, name }) => <option key={slug} value={slug}>{name}</option>)}</select><ChevronDown /></div></div>
      <div className="field"><label htmlFor={`ai-thinking-${part}`}>Thinking<span className="visually-hidden"> for {partNames[part]}</span></label><div className="select"><select id={`ai-thinking-${part}`} value={choice.thinking} disabled={busy} onChange={event => change(part, { ...choice, thinking: event.target.value as Thinking })}>{thinkingLevels.map(level => <option key={level} value={level}>{thinkingNames[level]}</option>)}</select><ChevronDown /></div></div>
      {used.missing && used.chosen ? <div id={`ai-missing-${part}`}><Notice tone="warning">Your ChatGPT account does not list {used.missing} any more. Karva uses your main model with automatic thinking until you choose another one.</Notice></div> : null}</li>)}</ul>
    {usedBy('write').model === usedBy('check').model ? <Notice tone="warning"><strong>{partNames.write} and {partNames.check} use the same model.</strong> Another model finds more of the writer’s mistakes. Choose a different one for one of them.</Notice> : null}
    <p className="helper">Automatic lets ChatGPT decide how long to think. More thinking is slower and uses more of your plan.</p>
    <div className="actions"><button className="button secondary" disabled={busy || !form.dirty} onClick={() => { void save(form.value); }}>{busy ? <LoaderCircle className="spin" /> : null}Save AI models</button>
      <button className="button ghost" disabled={busy || !Object.keys(form.value).length && !form.dirty} onClick={() => { void save({}); }}>Use recommended</button></div>
  </div>;
}
