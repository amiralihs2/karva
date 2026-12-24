import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import type { JobSettings as Settings, JobsSnapshot } from '../../src/jobs/types.ts';
import { api } from '../api.ts';
import { scoutShares } from '../jobs.ts';
import { useEdit, type JobsController } from '../useJobs.ts';
import { useUnsaved } from '../unsaved.ts';
import { JobKeys, JobSources, type KeySite } from './JobSources.tsx';
import { Notice } from './Primitives.tsx';

const limits = [
  { key: 'matchesPerDay', label: 'Jobs to check per day', max: 100, min: 0, help: 'Each check uses your ChatGPT plan.' },
  { key: 'draftsPerDay', label: 'Jobs to write documents for per day', max: 10, min: 0, help: 'Karva writes these by itself for the best jobs. 0 turns it off.' },
  { key: 'maxAgeDays', label: 'Oldest job in days', max: 60, min: 1, help: 'For job sites. Jobs on a company’s own career page stay longer, because the page lists only open jobs.' },
] as const;

function SearchSettings({ snapshot, jobs }: { snapshot: JobsSnapshot; jobs: JobsController }) {
  const form = useEdit<Record<(typeof limits)[number]['key'], string>>({ matchesPerDay: `${snapshot.settings.matchesPerDay}`, draftsPerDay: `${snapshot.settings.draftsPerDay}`, maxAgeDays: `${snapshot.settings.maxAgeDays}` });
  const [problem, setProblem] = useState('');
  const { settings } = snapshot, error = problem || jobs.error('settings'), busy = jobs.busy('settings');
  useUnsaved(form.dirty);
  const change = (patch: Partial<Settings>) => jobs.act('settings', () => api<Settings>('/jobs/settings', { method: 'PATCH', body: patch }));
  const save = async () => {
    const wrong = limits.find(({ key, min, max }) => { const number = Number(form.value[key]); return !/^\d+$/.test(form.value[key].trim()) || number < min || number > max; });
    if (wrong) { setProblem(`“${wrong.label}” must be a number from ${wrong.min} to ${wrong.max}.`); return; }
    setProblem('');
    if (await change(Object.fromEntries(limits.map(({ key }) => [key, Number(form.value[key])])))) form.saved(form.value);
  };
  const toggle = (label: string, checked: boolean, patch: (checked: boolean) => Partial<Settings>, options?: { disabled?: boolean; help?: string }) => <div key={label}><label className="check"><input type="checkbox" checked={checked} disabled={busy || options?.disabled} onChange={event => { void change(patch(event.target.checked)); }} />{label}</label>{options?.help ? <p className="helper check-help">{options.help}</p> : null}</div>;
  return <div className="card">
    {error ? <Notice tone="error">{error}</Notice> : null}
    {toggle('Search every hour while Karva is open', settings.automatic, automatic => ({ automatic }))}
    {toggle('Let Scout look for new companies and posts once a day', settings.scoutDaily, scoutDaily => ({ scoutDaily }), { help: `${scoutShares} You decide what to follow.` })}
    <form className="stack full" onSubmit={event => { event.preventDefault(); void save(); }}>{limits.map(({ key, label, min, max, help }) => <div className="field number" key={key}><label htmlFor={`limit-${key}`}>{label}</label><input id={`limit-${key}`} type="number" inputMode="numeric" min={min} max={max} value={form.value[key]} aria-describedby={`limit-${key}-help`} onChange={event => { setProblem(''); form.set({ ...form.value, [key]: event.target.value }); }} /><p className="helper" id={`limit-${key}-help`}>{help}</p></div>)}
      <div className="actions"><button className="button secondary" disabled={busy || !form.dirty} formNoValidate>Save limits</button></div></form>
  </div>;
}

export function JobSettings({ jobs }: { jobs: JobsController }) {
  const { snapshot } = jobs, [keyForm, setKeyForm] = useState<KeySite>();
  if (!snapshot) return <section className="settings-row"><div><h2 className="card-title">Job search</h2></div><div className="card">{jobs.loadError ? <Notice tone="error">{jobs.loadError} <button className="link" onClick={() => { void jobs.refresh(); }}>Try again</button></Notice> : <p className="helper">Loading…</p>}</div></section>;
  return <>
    <section className="settings-row"><div><h2 className="card-title">Job search</h2><p>What Karva does by itself, and how much of your ChatGPT plan it may use.</p></div><SearchSettings snapshot={snapshot} jobs={jobs} /></section>
    <section className="settings-row"><div><h2 className="card-title">Where Karva searches</h2><p>Karva reads only public job lists, slowly, and stops when a site says no.</p></div><JobSources snapshot={snapshot} jobs={jobs} onKey={setKeyForm} /></section>
    <section className="settings-row"><div><h2 className="card-title">Adzuna and Jooble</h2><p>Two search engines that collect jobs from many sites. Each needs a free key of your own.</p></div><JobKeys snapshot={snapshot} jobs={jobs} open={keyForm} onOpen={setKeyForm} /></section>
    <section className="settings-row"><div><h2 className="card-title">Writing prompts</h2><p>How your CV and cover letters should sound.</p></div>
      <div className="card"><p className="helper">{(['cv', 'letter'] as const).map(kind => `${kind === 'cv' ? 'CV' : 'Cover letter'}: ${snapshot.prompts.find(prompt => prompt.kind === kind && prompt.isDefault)?.name ?? 'built in'}`).join(' · ')}</p><a className="button secondary" href="#/writing">Edit writing prompts<ArrowRight /></a></div></section>
  </>;
}
