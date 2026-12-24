import { useLayoutEffect, useState } from 'react';
import { ArrowUpRight, ChevronDown, LoaderCircle, Plus, Trash2 } from 'lucide-react';
import type { Company, JobSettings, JobsSnapshot } from '../../src/jobs/types.ts';
import { api } from '../api.ts';
import { counted, findSources, groupNames, groupState, jobSites, keySites, providerNames, sourceGroups, sourceRows, sourceState, type KeySite, type SourceGroup, type SourceRow } from '../jobs.ts';
import { keySaved, keysSaved } from '../keys.ts';
import type { JobsController } from '../useJobs.ts';
import { useUnsaved } from '../unsaved.ts';
import { useShown } from './JobParts.tsx';
import { Dialog, focusSoon, Notice } from './Primitives.tsx';

const setSites = (sources: Partial<JobSettings['sources']>) => api<JobSettings>('/jobs/settings', { method: 'PATCH', body: { sources } });
const setCompany = (id: string, enabled: boolean) => api<Company>(`/companies/${id}`, { method: 'PATCH', body: { enabled } });

function Source({ row, jobs, busy, onKey, onRemove }: { row: SourceRow; jobs: JobsController; busy: boolean; onKey: (site: KeySite) => void; onRemove: (company: Company) => void }) {
  const name = `source:${row.id}`, { text, problem } = sourceState(row), error = jobs.error(name) || problem, site = row.site;
  // The fixed career sites can only be switched off; there is nothing the user added that could be removed.
  const removable = row.company && row.company.provider !== 'feed' ? row.company : undefined;
  return <li><label className="check"><input type="checkbox" checked={row.enabled} disabled={busy || row.needsKey || jobs.busy(name)} onChange={event => { const on = event.target.checked; void jobs.act<unknown>(name, () => site ? setSites({ [site]: on }) : setCompany(row.id, on)); }} />{row.name}</label>
    <span>{row.needsKey ? <button className="link" onClick={() => onKey(site as KeySite)}>Add a free key<span className="visually-hidden"> for {row.name}</span></button> : text}</span>
    {removable ? <button className="icon-button" title="Remove" aria-label={`Remove ${row.name}`} disabled={busy || jobs.busy(name)} onClick={() => onRemove(removable)}><Trash2 /></button> : null}
    {error ? <p className="failed">{error}</p> : null}</li>;
}

function Group({ group, all, rows, searching, jobs, onKey, onRemove }: { group: SourceGroup; all: SourceRow[]; rows: SourceRow[]; searching: string; jobs: JobsController; onKey: (site: KeySite) => void; onRemove: (company: Company) => void }) {
  const [opened, setOpened] = useState(false);
  const shown = useShown(8, searching), count = rows.length <= shown.count + 2 ? rows.length : shown.count;
  const open = opened || !!searching, name = `group:${group}`, busy = jobs.busy(name), { on, problems, text } = groupState(all), usable = all.filter(row => !row.needsKey);
  const switchAll = (enabled: boolean) => jobs.act(name, async () => {
    const changed = usable.filter(row => row.enabled !== enabled), sites = changed.flatMap(row => row.site ? [[row.site, enabled]] : []);
    try {
      if (sites.length) await setSites(Object.fromEntries(sites));
      for (const row of changed) if (row.company) await setCompany(row.id, enabled);
    } catch (error) { await jobs.refresh(); throw error; }
  });
  return <li><div className="source-group"><input type="checkbox" aria-label={`All: ${groupNames[group]}`} checked={!!usable.length && on === usable.length} disabled={busy || !usable.length} ref={box => { if (box) box.indeterminate = on > 0 && on < usable.length; }} onChange={event => { void switchAll(event.target.checked); }} />
    <button aria-expanded={open} aria-controls={`sources-${group}`} disabled={!!searching} onClick={() => setOpened(!opened)}><strong>{groupNames[group]}</strong><span className="helper">{busy ? 'Saving…' : text}{problems && !busy ? <span className="failed"> · {problems} with a problem</span> : null}</span><ChevronDown /></button></div>
    {jobs.error(name) ? <Notice tone="error">{jobs.error(name)}</Notice> : null}
    <div className="group-body" id={`sources-${group}`} hidden={!open}>{open ? <><ul className="companies">{rows.slice(0, count).map(row => <Source key={row.id} row={row} jobs={jobs} busy={busy} onKey={onKey} onRemove={onRemove} />)}</ul>
      {rows.length > count ? <div className="actions"><button className="button ghost small" onClick={shown.more}>Show more</button><span className="helper">{count} of {rows.length} shown</span></div> : null}</> : null}</div></li>;
}

function AddCompany({ jobs, onAdded }: { jobs: JobsController; onAdded: () => void }) {
  const [open, setOpen] = useState(false), [value, setValue] = useState({ url: '', name: '' }), [added, setAdded] = useState('');
  const names = Object.values(providerNames), busy = jobs.busy('company');
  const add = async () => {
    setAdded('');
    const company = await jobs.act('company', () => api<Company>('/companies', { method: 'POST', body: { url: value.url.trim(), ...value.name.trim() ? { name: value.name.trim() } : {} } }));
    if (company) { setValue({ url: '', name: '' }); setAdded(company.name); setOpen(false); onAdded(); focusSoon('add-company'); }
  };
  return <>{added ? <Notice>{added} added under “{groupNames.own}”. Karva reads it in the next search.</Notice> : null}
    {!open ? <button className="button secondary" id="add-company" onClick={() => { setAdded(''); setValue({ url: '', name: '' }); jobs.clearErrors('company'); setOpen(true); focusSoon('company-url'); }}><Plus />Add a company</button>
      : <form className="stack full" onSubmit={event => { event.preventDefault(); void add(); }}>
        <div className="field"><label htmlFor="company-url">Address of its job page</label><input id="company-url" inputMode="url" required maxLength={400} value={value.url} placeholder="https://jobs.lever.co/company" aria-describedby="company-help" onChange={event => setValue({ ...value, url: event.target.value })} /><p className="helper" id="company-help">Works with {names.slice(0, -1).join(', ')} and {names.at(-1)} pages.</p></div>
        <div className="field"><label htmlFor="company-name">Name (optional)</label><input id="company-name" maxLength={100} value={value.name} onChange={event => setValue({ ...value, name: event.target.value })} /></div>
        {jobs.error('company') ? <Notice tone="error">{jobs.error('company')}</Notice> : null}
        <div className="actions"><button className="button primary" disabled={busy || !value.url.trim()}>{busy ? <LoaderCircle className="spin" /> : null}{busy ? 'Checking the page…' : 'Add company'}</button><button type="button" className="button ghost" disabled={busy} onClick={() => { setOpen(false); focusSoon('add-company'); }}>Cancel</button></div></form>}</>;
}

export function JobSources({ snapshot, jobs, onKey }: { snapshot: JobsSnapshot; jobs: JobsController; onKey: (site: KeySite) => void }) {
  const [text, setText] = useState(''), [removing, setRemoving] = useState<Company>();
  const wanted = text.trim(), rows = sourceRows(snapshot, undefined, keysSaved()), found = findSources(rows, wanted), name = removing ? `source:${removing.id}` : '';
  const showKey = (site: KeySite) => { onKey(site); focusSoon(`key-${site}-0`); };
  return <div className="card">
    {snapshot.settings.sources.companies ? null : <Notice tone="warning">Career pages are switched off, so Karva reads at most {jobSites.slice(0, -1).map(site => site.name.replace(/ \(.*/, '')).join(', ')} and {jobSites.at(-1)!.name}. <button className="link" disabled={jobs.busy('career')} onClick={() => { void jobs.act('career', () => setSites({ companies: true })); }}>Switch them on</button></Notice>}
    {jobs.error('career') ? <Notice tone="error">{jobs.error('career')}</Notice> : null}
    <div className="field full"><label htmlFor="source-search">{counted(rows.length, 'source')}, {rows.filter(row => row.enabled).length} switched on</label><input id="source-search" type="search" value={text} placeholder="Search by name" onChange={event => setText(event.target.value)} /></div>
    {found.length ? <ul className="source-groups">{sourceGroups.map(group => { const own = found.filter(row => row.group === group); return own.length ? <Group key={group} group={group} all={rows.filter(row => row.group === group)} rows={own} searching={wanted} jobs={jobs} onKey={showKey} onRemove={setRemoving} /> : null; })}</ul> : <p className="helper" role="status">No source with this name.</p>}
    <AddCompany jobs={jobs} onAdded={() => setText('')} />
    {removing ? <Dialog title={`Remove ${removing.name}?`} error={jobs.error(name)} onClose={() => setRemoving(undefined)}><p className="helper">Karva stops reading its jobs. Jobs you already have stay. You can also just switch it off.</p>
      <div className="actions"><button className="button secondary" onClick={() => setRemoving(undefined)}>Cancel</button><button className="button primary" disabled={jobs.busy(name)} onClick={() => { void jobs.act(name, () => api(`/companies/${removing.id}`, { method: 'DELETE' })).then(done => { if (done) { setRemoving(undefined); focusSoon('source-search'); } }); }}>Remove company</button></div></Dialog> : null}
  </div>;
}

type KeyName = typeof keySites[number]['fields'][number][0];
type Keys = Partial<Record<KeyName, string>>;

/** Exists only while it is open, so every opening starts empty and without the error of the last try. */
function KeyForm({ item, jobs, send, onClose }: { item: typeof keySites[number]; jobs: JobsController; send: (keys: Keys) => Promise<unknown>; onClose: () => void }) {
  const [value, setValue] = useState<Keys>({}), { site, name, url } = item, fields: readonly (readonly [KeyName, string])[] = item.fields, action = `keys:${site}`, busy = jobs.busy(action), error = jobs.error(action);
  useUnsaved(fields.some(([key]) => !!value[key]?.trim()));
  const save = async () => { if (await send(Object.fromEntries(fields.map(([key]) => [key, value[key]!.trim()])))) onClose(); };
  return <form className="stack full" autoComplete="off" onSubmit={event => { event.preventDefault(); void save(); }}>
    <p className="helper"><a className="link" href={url} target="_blank" rel="noreferrer">Get a free key from {name}<ArrowUpRight /></a> {'help' in item ? `${item.help} ` : ''}Read the site’s terms there. Karva keeps the key on this computer and sends it only to {name}.</p>
    <div className={fields.length > 1 ? 'form-pair' : undefined}>{fields.map(([key, label], index) => <div className="field" key={key}><label htmlFor={`key-${site}-${index}`}>{name} {label.charAt(0).toLowerCase() + label.slice(1)}</label><input id={`key-${site}-${index}`} type="password" autoComplete="off" spellCheck={false} required maxLength={200} value={value[key] ?? ''} onChange={event => setValue({ ...value, [key]: event.target.value })} /></div>)}</div>
    {error ? <Notice tone="error">{error}</Notice> : null}
    <div className="actions"><button className="button primary" disabled={busy || fields.some(([key]) => !value[key]?.trim())}>{busy ? <LoaderCircle className="spin" /> : null}Save {fields.length > 1 ? 'keys' : 'key'}</button><button type="button" className="button ghost" disabled={busy} onClick={onClose}>Cancel</button></div></form>;
}

/** Keys only travel to the server. It never sends them back, so a saved key is shown as “Saved” and the fields stay empty. */
function KeyItem({ item, ready, open, onOpen, jobs }: { item: typeof keySites[number]; ready: boolean; open: boolean; onOpen: (site?: KeySite) => void; jobs: JobsController }) {
  const [asking, setAsking] = useState(false), [removed, setRemoved] = useState(false);
  const { site, name } = item, action = `keys:${site}`, busy = jobs.busy(action), { clearErrors } = jobs;
  useLayoutEffect(() => clearErrors(action), [open, asking, action, clearErrors]);
  const send = (keys: Keys) => { setRemoved(false); return jobs.act(action, async () => { await api('/jobs/keys', { method: 'PUT', body: keys }); keySaved(site); return true; }); };
  const remove = async () => { if (await send(Object.fromEntries(item.fields.map(([key]) => [key, ''])))) { setAsking(false); setRemoved(true); focusSoon(`key-${site}`); } };
  return <li><div className="key-head"><h3>{name}</h3><span className={`badge ${ready ? 'approved' : ''}`}>{ready ? 'Saved' : 'No key yet'}</span>
    {open ? null : <div className="actions"><button className="button secondary small" id={`key-${site}`} disabled={busy} onClick={() => { onOpen(site); focusSoon(`key-${site}-0`); }}>{ready ? 'Replace' : 'Add key'}<span className="visually-hidden"> for {name}</span></button>{ready ? <button className="button ghost small" disabled={busy} onClick={() => setAsking(true)}>Remove<span className="visually-hidden"> key for {name}</span></button> : null}</div>}</div>
    {removed && ready ? <Notice tone="warning">Karva still gets a key for {name} from the way it is started on this computer.</Notice> : null}
    {open ? <KeyForm item={item} jobs={jobs} send={send} onClose={() => { onOpen(undefined); focusSoon(`key-${site}`); }} /> : null}
    {asking ? <Dialog title={`Remove the ${name} key?`} error={jobs.error(action)} onClose={() => setAsking(false)}><p className="helper">Karva stops searching {name}. Jobs you already have stay.</p>
      <div className="actions"><button className="button secondary" onClick={() => setAsking(false)}>Cancel</button><button className="button primary" disabled={busy} onClick={() => { void remove(); }}>Remove key</button></div></Dialog> : null}</li>;
}
export function JobKeys({ snapshot, jobs, open, onOpen }: { snapshot: JobsSnapshot; jobs: JobsController; open?: KeySite; onOpen: (site?: KeySite) => void }) {
  return <div className="card"><ul className="keys">{keySites.map(item => <KeyItem key={item.site} item={item} ready={item.site === 'adzuna' ? snapshot.adzunaReady : !!snapshot.joobleReady} open={open === item.site} onOpen={onOpen} jobs={jobs} />)}</ul></div>;
}
