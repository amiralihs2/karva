import { useState } from 'react';
import { ArrowRight, LoaderCircle, Trash2 } from 'lucide-react';
import type { Company, JobSettings as Settings, JobsSnapshot } from '../../src/jobs/types.ts';
import { api } from '../api.ts';
import { counted, providerNames, scoutShares } from '../jobs.ts';
import { useEdit, type JobsController } from '../useJobs.ts';
import { useUnsaved } from '../unsaved.ts';
import { useShown } from './JobParts.tsx';
import { Dialog, focusSoon, Notice } from './Primitives.tsx';

const limits = [
  { key: 'matchesPerDay', label: 'Jobs to check per day', max: 100, min: 0, help: 'Each check uses your ChatGPT plan.' },
  { key: 'draftsPerDay', label: 'Jobs to write documents for per day', max: 10, min: 0, help: 'Karva writes these by itself for the best jobs. 0 turns it off.' },
  { key: 'maxAgeDays', label: 'Oldest job in days', max: 60, min: 1, help: 'For job sites. Jobs on a company’s own career page stay longer, because the page lists only open jobs.' },
] as const;
const sources = [['arbeitnow', 'Arbeitnow'], ['himalayas', 'Himalayas (remote jobs)'], ['adzuna', 'Adzuna'], ['companies', 'Company career pages']] as const;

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
    <fieldset><legend>Where Karva searches</legend><div className="check-list">{sources.map(([key, label]) => { const missing = key === 'adzuna' && !snapshot.adzunaReady; return toggle(label, settings.sources[key] && !missing, checked => ({ sources: { ...settings.sources, [key]: checked } }), missing ? { disabled: true, help: 'Off. Adzuna needs your own free keys. Get them at developer.adzuna.com and start Karva with JOB_AGENT_ADZUNA_APP_ID and JOB_AGENT_ADZUNA_APP_KEY.' } : undefined); })}</div></fieldset>
    <form className="stack full" onSubmit={event => { event.preventDefault(); void save(); }}>{limits.map(({ key, label, min, max, help }) => <div className="field number" key={key}><label htmlFor={`limit-${key}`}>{label}</label><input id={`limit-${key}`} type="number" inputMode="numeric" min={min} max={max} value={form.value[key]} aria-describedby={`limit-${key}-help`} onChange={event => { setProblem(''); form.set({ ...form.value, [key]: event.target.value }); }} /><p className="helper" id={`limit-${key}-help`}>{help}</p></div>)}
      <div className="actions"><button className="button secondary" disabled={busy || !form.dirty} formNoValidate>Save limits</button></div></form>
  </div>;
}

function Companies({ snapshot, jobs }: { snapshot: JobsSnapshot; jobs: JobsController }) {
  const [text, setText] = useState('');
  const [adding, setAdding] = useState({ url: '', name: '' });
  const [added, setAdded] = useState('');
  const [removing, setRemoving] = useState<Company>();
  const wanted = text.trim().toLowerCase();
  const shown = snapshot.companies.filter(company => !wanted || company.name.toLowerCase().includes(wanted)).sort((a, b) => a.name.localeCompare(b.name));
  const { count, more } = useShown(8, wanted);
  const add = async () => {
    setAdded('');
    const company = await jobs.act('company', () => api<Company>('/companies', { method: 'POST', body: { url: adding.url.trim(), ...adding.name.trim() ? { name: adding.name.trim() } : {} } }));
    if (company) { setAdding({ url: '', name: '' }); setAdded(company.name); setText(''); }
  };
  return <div className="card flush-list">
    <form className="stack full" onSubmit={event => { event.preventDefault(); void add(); }}>
      <div className="field"><label htmlFor="company-url">Add a company by its job page</label><input id="company-url" inputMode="url" required maxLength={400} value={adding.url} placeholder="https://jobs.lever.co/company" aria-describedby="company-help" onChange={event => setAdding({ ...adding, url: event.target.value })} /><p className="helper" id="company-help">Works with {Object.values(providerNames).slice(0, -1).join(', ')} and {Object.values(providerNames).at(-1)} pages.</p></div>
      <div className="field"><label htmlFor="company-name">Name (optional)</label><input id="company-name" maxLength={100} value={adding.name} onChange={event => setAdding({ ...adding, name: event.target.value })} /></div>
      {jobs.error('company') ? <Notice tone="error">{jobs.error('company')}</Notice> : null}{added ? <Notice>{added} added. Karva reads it in the next search.</Notice> : null}
      <div className="actions"><button className="button secondary" disabled={jobs.busy('company') || !adding.url.trim()}>{jobs.busy('company') ? <LoaderCircle className="spin" /> : null}{jobs.busy('company') ? 'Checking the page…' : 'Add company'}</button></div></form>
    <div className="field full"><label htmlFor="company-search" id="companies-title" tabIndex={-1}>{counted(snapshot.companies.length, 'company', 'companies')}, {snapshot.companies.filter(company => company.enabled).length} switched on</label><input id="company-search" type="search" value={text} placeholder="Search companies" onChange={event => setText(event.target.value)} /></div>
    {shown.length ? <ul className="companies">{shown.slice(0, count).map(company => { const name = `company:${company.id}`, busy = jobs.busy(name); return <li key={company.id}><label className="check"><input type="checkbox" checked={company.enabled} disabled={busy} onChange={event => { void jobs.act(name, () => api(`/companies/${company.id}`, { method: 'PATCH', body: { enabled: event.target.checked } })); }} />{company.name}</label>
      <span className={jobs.error(name) || company.error ? 'failed' : ''}>{jobs.error(name) || company.error || (company.openJobs === undefined ? 'Not read yet' : counted(company.openJobs, 'open job'))}</span>
      <button className="icon-button" title="Remove" aria-label={`Remove ${company.name}`} disabled={busy} onClick={() => setRemoving(company)}><Trash2 /></button></li>; })}</ul> : <p className="helper">{wanted ? 'No company with this name.' : 'No companies yet.'}</p>}
    {shown.length > count ? <button className="button ghost small" onClick={more}>Show more</button> : null}
    {removing ? <Dialog title={`Remove ${removing.name}?`} error={jobs.error(`company:${removing.id}`)} onClose={() => setRemoving(undefined)}><p className="helper">Karva stops reading its jobs. Jobs you already have stay. You can also just switch it off.</p>
      <div className="actions"><button className="button secondary" onClick={() => setRemoving(undefined)}>Cancel</button><button className="button primary" disabled={jobs.busy(`company:${removing.id}`)} onClick={() => { void jobs.act(`company:${removing.id}`, () => api(`/companies/${removing.id}`, { method: 'DELETE' })).then(done => { if (done) { setRemoving(undefined); focusSoon('company-search'); } }); }}>Remove company</button></div></Dialog> : null}
  </div>;
}

export function JobSettings({ jobs }: { jobs: JobsController }) {
  const { snapshot } = jobs;
  if (!snapshot) return <section className="settings-row"><div><h2 className="card-title">Job search</h2></div><div className="card">{jobs.loadError ? <Notice tone="error">{jobs.loadError} <button className="link" onClick={() => { void jobs.refresh(); }}>Try again</button></Notice> : <p className="helper">Loading…</p>}</div></section>;
  return <>
    <section className="settings-row"><div><h2 className="card-title">Job search</h2><p>What Karva does by itself, and how much of your ChatGPT plan it may use.</p></div><SearchSettings snapshot={snapshot} jobs={jobs} /></section>
    <section className="settings-row"><div><h2 className="card-title">Companies</h2><p>Karva reads the public job pages of these companies in every search.</p></div><Companies snapshot={snapshot} jobs={jobs} /></section>
    <section className="settings-row"><div><h2 className="card-title">Writing prompts</h2><p>How your CV and cover letters should sound.</p></div>
      <div className="card"><p className="helper">{(['cv', 'letter'] as const).map(kind => `${kind === 'cv' ? 'CV' : 'Cover letter'}: ${snapshot.prompts.find(prompt => prompt.kind === kind && prompt.isDefault)?.name ?? 'built in'}`).join(' · ')}</p><a className="button secondary" href="#/writing">Edit writing prompts<ArrowRight /></a></div></section>
  </>;
}
