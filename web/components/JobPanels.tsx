import { useState } from 'react';
import { ArrowUpRight, Check, Copy, LoaderCircle, RefreshCw, Send } from 'lucide-react';
import type { Fact } from '../../src/domain.ts';
import type { Company, JobDetail, Requirement } from '../../src/jobs/types.ts';
import { api } from '../api.ts';
import { contactDetails, counted, dayOf, eventText, hasApplied, leftOut, nextDate, today, webUrl } from '../jobs.ts';
import { useEdit, type JobsController } from '../useJobs.ts';
import { useUnsaved } from '../unsaved.ts';
import { DueBadge, StageSelect } from './JobParts.tsx';
import { focusSoon, Notice } from './Primitives.tsx';

const statuses: Record<Requirement['status'], [label: string, tone: string]> = { met: ['Met', 'approved'], partly: ['Partly', 'draft'], gap: ['Gap', 'warning'], unknown: ['Unknown', ''] };

export function Requirements({ detail, jobs, working }: { detail: JobDetail; jobs: JobsController; working: boolean }) {
  const { job, facts, stale } = detail, { match } = job, name = `match:${job.id}`;
  const checking = working || jobs.busy(name), error = jobs.error(name) || (checking ? '' : job.matchError);
  const check = () => { void jobs.act(name, () => api(`/jobs/${job.id}/match`, { method: 'POST', body: {} })).then(() => focusSoon('requirements-title')); };
  const button = (label: string, tone: string) => <button className={`button ${tone} small`} disabled={checking} onClick={check}>{checking ? <LoaderCircle className="spin" /> : <RefreshCw />}{checking ? 'Checking…' : label}</button>;
  const lang = match?.postingLanguage === 'German' ? 'de' : undefined;
  const requirements = match ? [...match.requirements].sort((a, b) => Number(a.importance === 'nice') - Number(b.importance === 'nice')) : [];
  const missing = match && leftOut(match);
  const count = (status: Requirement['status']) => requirements.filter(item => item.status === status).length;
  return <section className="card" aria-labelledby="requirements-title"><header className="card-head"><div><h2 className="card-title" id="requirements-title" tabIndex={-1}>What they ask for</h2>
    <p role="status">{checking ? 'Karva is checking this job against your profile.' : match ? (['met', 'partly', 'gap', 'unknown'] as const).filter(count).map(status => `${count(status)} ${statuses[status][0].toLowerCase()}`).join(' · ') || (missing ? 'Karva couldn’t confirm any requirement.' : 'The posting names no clear requirements.') : 'Karva hasn’t checked this job yet.'}</p></div>
    {match && !stale && !error ? null : button(match ? 'Check again' : 'Check this job', match ? 'secondary' : 'primary')}</header>
    {error || stale || missing || match?.blockers.length ? <div className="card-body stack">
      {error ? <Notice tone="error">{error}</Notice> : null}
      {stale && !checking ? <Notice>Your profile changed after this check. Check again to see the current result.</Notice> : null}
      {match?.blockers.map((blocker, index) => <Notice tone="warning" key={index}><strong>This could stop you: {blocker.reason}</strong>{blocker.quote ? <p lang={lang}>“{blocker.quote}”</p> : null}</Notice>)}
      {missing?.uncertain ? <Notice tone="warning"><strong>This result is uncertain.</strong> ChatGPT named {counted(missing.count, 'more requirement')} that Karva couldn’t find in the posting. Read the full posting before you decide.</Notice>
        : missing ? <p className="helper">{counted(missing.count, 'requirement')} left out, because Karva couldn’t find {missing.count === 1 ? 'it' : 'them'} in the posting. The result is “Maybe” at best.</p> : null}</div> : null}
    {requirements.length ? <ul className="rows">{requirements.map((item, index) => { const [label, tone] = statuses[item.status]; const proof = item.factIds.flatMap(id => facts[id] ? [facts[id]] : []);
      return <li key={index} className="requirement"><div className="requirement-head"><strong>{item.requirement}</strong><span className="caption">{item.importance === 'must' ? 'Must have' : 'Nice to have'}</span><span className={`badge ${tone}`}>{label}</span></div>
        <dl>{item.quote ? <><dt>Posting</dt><dd lang={lang}>“{item.quote}”</dd></> : null}
          {proof.length ? <><dt>Your profile</dt>{proof.map((fact, number) => <dd key={number}><strong>{fact.label}</strong>{fact.value === fact.label ? '' : `: ${fact.value}`}</dd>)}</> : null}
          {item.note ? <><dt>Note</dt><dd>{item.note}</dd></> : null}</dl></li>; })}</ul> : null}
  </section>;
}

/** The day can be corrected, because the user may mark an application later than it was sent. */
function AppliedOn({ id, at, jobs, name, reload }: { id: string; at: string; jobs: JobsController; name: string; reload: () => Promise<void> }) {
  const form = useEdit(dayOf(at));
  useUnsaved(form.dirty);
  const save = async () => { if (await jobs.change(id, { appliedAt: form.value }, name)) { await reload(); form.saved(form.value); focusSoon('applied-on'); } };
  return <form className="field" onSubmit={event => { event.preventDefault(); void save(); }}><label htmlFor="applied-on">Applied on</label><input id="applied-on" type="date" required max={today()} value={form.value} onChange={event => form.set(event.target.value)} />
    {form.dirty ? <div className="actions"><button className="button secondary small" disabled={jobs.busy(name)}>Save date</button></div> : null}</form>;
}

export function ApplyPanel({ detail, jobs, facts, reload }: { detail: JobDetail; jobs: JobsController; facts: Fact[]; reload: () => Promise<void> }) {
  const { job } = detail, url = webUrl(job.url), contact = contactDetails(facts), name = `apply:${job.id}`;
  const [copied, setCopied] = useState('');
  const sent = hasApplied(job.stage);
  const copy = (label: string, value: string) => { navigator.clipboard.writeText(value).then(() => setCopied(label), () => setCopied('failed')); };
  return <section className="card" aria-labelledby="apply-title"><header className="card-head"><div><h2 className="card-title" id="apply-title" tabIndex={-1}>Apply</h2><p>You send the application yourself. Karva never does.</p></div></header>
    <div className="card-body stack">
      {url ? <a className="button secondary" href={url} target="_blank" rel="noreferrer">Open posting<ArrowUpRight /></a> : <p className="helper">This job has no link. Use the contact in the posting.</p>}
      {contact.length ? <ul className="copy-list" aria-label="Copy your contact data">{contact.map(({ label, value }) => <li key={label}><span className="caption">{label}</span><span>{value}</span>
        <button className="icon-button" title={`Copy ${label.toLowerCase()}`} aria-label={`Copy ${label.toLowerCase()}`} onClick={() => copy(label, value)}>{copied === label ? <Check /> : <Copy />}</button></li>)}</ul> : <p className="helper">Accept your name, e-mail and phone in your <a href="#/profile">profile</a> to copy them here.</p>}
      <p className="visually-hidden" role="status">{copied && copied !== 'failed' ? `${copied} copied` : ''}</p>
      {copied === 'failed' ? <Notice tone="error">Copying didn’t work. Select the text and copy it yourself.</Notice> : null}
      {jobs.error(name) ? <Notice tone="error">{jobs.error(name)}</Notice> : null}
      {sent ? null : <button className="button secondary" disabled={jobs.busy(name)} onClick={() => { void jobs.change(job.id, { stage: 'applied' }, name).then(async saved => { if (saved) { await reload(); focusSoon('apply-title'); } }); }}><Send />I applied</button>}
      {sent && job.appliedAt ? <AppliedOn id={job.id} at={job.appliedAt} jobs={jobs} name={name} reload={reload} /> : null}
    </div></section>;
}

export function Tracking({ detail, jobs, reload }: { detail: JobDetail; jobs: JobsController; reload: () => Promise<void> }) {
  const { job } = detail, name = `notes:${job.id}`;
  const form = useEdit({ nextAction: job.nextAction, nextActionAt: job.nextActionAt ?? '', notes: job.notes });
  const { value, dirty } = form;
  useUnsaved(dirty);
  const save = async (next = value) => {
    if (await jobs.change(job.id, next, name)) { await reload(); form.saved(next); }
  };
  const done = !!job.nextAction || !!job.nextActionAt, date = nextDate(job);
  return <section className="card" aria-labelledby="tracking-title"><header className="card-head"><h2 className="card-title" id="tracking-title" tabIndex={-1}>Your notes</h2>{date ? <DueBadge date={date} /> : null}</header>
    <form className="card-body stack" onSubmit={event => { event.preventDefault(); void save(); }}>
      <div className="field"><label htmlFor="job-stage">Stage</label><StageSelect id="job-stage" job={job} jobs={jobs} onMoved={() => { void reload(); }} />{jobs.error(`job:${job.id}`) ? <Notice tone="error">{jobs.error(`job:${job.id}`)}</Notice> : null}</div>
      <div className="field"><label htmlFor="next-action">Next step</label><input id="next-action" value={value.nextAction} maxLength={300} placeholder="e.g. Ask about my application" onChange={event => form.set({ ...value, nextAction: event.target.value })} /></div>
      <div className="field"><label htmlFor="next-date">Do it on</label><input id="next-date" type="date" value={value.nextActionAt} onChange={event => form.set({ ...value, nextActionAt: event.target.value })} /></div>
      <div className="field"><label htmlFor="job-notes">Notes</label><textarea id="job-notes" className="grow" rows={3} value={value.notes} maxLength={5000} onChange={event => form.set({ ...value, notes: event.target.value })} /></div>
      {jobs.error(name) ? <Notice tone="error">{jobs.error(name)}</Notice> : null}
      <div className="actions"><button className="button secondary small" disabled={!dirty || jobs.busy(name)}>Save</button>
        {done && !dirty ? <button type="button" className="button ghost small" disabled={jobs.busy(name)} onClick={() => { void save({ ...value, nextAction: '', nextActionAt: '' }).then(() => focusSoon('next-action')); }}>Next step done</button> : null}</div>
    </form></section>;
}

const dayFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
export function History({ detail, companies }: { detail: JobDetail; companies: Company[] }) {
  const events = [...detail.job.history].reverse();
  return <section className="card" aria-labelledby="history-title"><header className="card-head"><h2 className="card-title" id="history-title">History</h2></header>
    {events.length ? <ol className="activity plain">{events.map((event, index) => <li key={index}><span>{eventText(event.message, detail.job, companies)}</span><time dateTime={event.at}>{dayFormat.format(new Date(event.at))}</time></li>)}</ol> : <p className="card-empty">Nothing yet.</p>}</section>;
}
