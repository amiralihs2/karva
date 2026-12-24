import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Bookmark, BookmarkCheck, ChevronDown, LoaderCircle, Plus, Undo2, X } from 'lucide-react';
import type { SearchTrack } from '../../src/domain.ts';
import type { JobsSnapshot, JobSummary, Lead } from '../../src/jobs/types.ts';
import { trackNames } from '../../src/facts.ts';
import { AddJob, useAddJob } from '../components/AddJob.tsx';
import { JobMeta, OldChecks, OtherSites, Score, useShown, VerdictBadge } from '../components/JobParts.tsx';
import { focusSoon, Notice, PageIntro } from '../components/Primitives.tsx';
import { SearchStatus } from '../components/SearchStatus.tsx';
import { api } from '../api.ts';
import { ago, counted, inView, scoutShares, searchJobs, stageLabels, webUrl, type JobInput, type JobView } from '../jobs.ts';
import type { JobsController } from '../useJobs.ts';
import type { WorkspaceController } from '../useWorkspace.ts';

type Tab = JobView | 'scout';
const tabs: [Tab, string][] = [['best', 'Best matches'], ['all', 'All'], ['dismissed', 'Dismissed'], ['scout', 'Scout']];
const pageSize = 30;
// Filters outlive the page, so coming back from a job shows the same list.
let remembered = { tab: 'best' as Tab, track: '', text: '' };

function JobRow({ job, jobs, working, undo, onDismiss, onRestore }: { job: JobSummary; jobs: JobsController; working?: 'matching' | 'writing'; undo: boolean; onDismiss: () => void; onRestore: () => void }) {
  const name = `job:${job.id}`, busy = jobs.busy(name), error = jobs.error(name);
  if (undo && job.stage === 'dismissed') return <li id={`row-${job.id}`} className="undo-row"><span>Dismissed “{job.title}”</span><button className="button ghost small" id={`undo-${job.id}`} disabled={busy} onClick={onRestore}><Undo2 />Undo</button></li>;
  const saved = job.stage === 'saved';
  return <li id={`row-${job.id}`} className="job-item">
    <Score match={job.match} />
    <div className="job-text"><a className="job-title" id={`open-${job.id}`} href={`#/jobs/${job.id}`}>{job.title}</a><JobMeta job={job} />
      {job.match ? <p className="job-why">{job.match.summary}</p> : null}
      {job.matchError && !job.match ? <p className="job-why failed">{job.matchError}</p> : null}
      {error ? <p className="job-why failed" role="alert">{error}</p> : null}</div>
    <div className="job-badges">{working ? <span className="badge">{working === 'matching' ? 'Checking…' : 'Writing…'}</span> : <VerdictBadge verdict={job.match?.verdict} />}
      {job.draft ? <span className={`badge ${job.draft.approved ? 'approved' : 'draft'}`}>{job.draft.approved ? 'Documents approved' : 'Documents to review'}</span> : null}
      {job.stage !== 'new' && !saved && job.stage !== 'dismissed' ? <span className="badge">{stageLabels[job.stage]}</span> : null}</div>
    <div className="job-actions">{job.stage === 'dismissed' ? <button className="button ghost small" disabled={busy} onClick={onRestore} aria-label={`Bring back ${job.title}`}><Undo2 />Bring back</button> : <>
      {job.stage === 'new' || saved ? <button className="button ghost small" disabled={busy} aria-pressed={saved} aria-label={saved ? `Saved: ${job.title}` : `Save ${job.title}`} onClick={() => { void jobs.change(job.id, { stage: saved ? 'new' : 'saved' }); }}>{saved ? <BookmarkCheck /> : <Bookmark />}{saved ? 'Saved' : 'Save'}</button> : null}
      {job.stage === 'new' || saved ? <button className="icon-button" disabled={busy} title="Dismiss" aria-label={`Dismiss ${job.title}`} onClick={onDismiss}><X /></button> : null}</>}</div>
  </li>;
}

function Leads({ leads, jobs, onAdd }: { leads: Lead[]; jobs: JobsController; onAdd: (job: Partial<JobInput>) => void }) {
  const open = leads.filter(lead => lead.status !== 'dismissed').sort((a, b) => Number(a.status !== 'new') - Number(b.status !== 'new') || b.foundAt.localeCompare(a.foundAt));
  const { count, more } = useShown(pageSize, 'leads');
  if (!open.length) return <p className="card-empty lead-empty">Nothing here yet. Scout finds companies that hire in your field and hiring posts, up to once a day. You choose what to follow. {scoutShares}</p>;
  const answer = (lead: Lead, action: 'follow' | 'dismiss') => jobs.act(`lead:${lead.id}`, () => api<Lead>(`/leads/${lead.id}`, { method: 'POST', body: { action } })).then(done => { if (done) focusSoon(action === 'follow' ? `lead-${lead.id}` : 'list-title'); });
  return <><p className="card-empty lead-empty">Scout found these companies and posts on the web. Follow a company and Karva reads its job page in every search.</p>
    <ul className="rows">{open.slice(0, count).map(lead => { const url = webUrl(lead.url), busy = jobs.busy(`lead:${lead.id}`), error = jobs.error(`lead:${lead.id}`), company = lead.kind === 'company'; const title = lead.title || lead.company;
      return <li key={lead.id} id={`lead-${lead.id}`} tabIndex={-1} className="lead-item"><div className="job-text"><strong>{title}</strong>
        <p className="job-meta"><span>{company ? 'Company' : 'Hiring post'}</span>{lead.company !== title ? <span>{lead.company}</span> : null}{lead.location ? <span>{lead.location}</span> : null}{lead.board ? <span>{counted(lead.board.openJobs, 'open job')}</span> : null}<span>found {ago(lead.foundAt)}</span></p>
        <p className="job-why">{lead.reason}</p>
        {lead.seenInSearch ? null : <p className="job-why unsure">Karva couldn’t confirm this link. Check it yourself.</p>}
        {company && !lead.board && lead.status === 'new' ? <p className="job-why">Karva can’t read this company’s job page. Open it and paste jobs you like.</p> : null}
        {error ? <p className="job-why failed" role="alert">{error}</p> : null}</div>
        <div className="actions">{lead.status === 'followed' ? <span className="badge approved">Following</span> : lead.board ? <button className="button secondary small" disabled={busy} onClick={() => { void answer(lead, 'follow'); }} aria-label={`Follow ${lead.company}`}>{busy ? <LoaderCircle className="spin" /> : <Plus />}Follow company</button> : null}
          {!company && lead.status === 'new' ? <button className="button secondary small" onClick={() => onAdd({ title: lead.title, company: lead.company, url: url ?? '', location: lead.location })} aria-label={`Paste the text of ${title}`}>Paste job text</button> : null}
          {url ? <a className="button ghost small" href={url} target="_blank" rel="noreferrer" aria-label={`Open link for ${title}`}>Open link<ArrowUpRight /></a> : null}
          {lead.status === 'new' ? <button className="button ghost small" disabled={busy} onClick={() => { void answer(lead, 'dismiss'); }} aria-label={`Dismiss ${title}`}>Dismiss</button> : null}</div></li>; })}</ul>
    {open.length > count ? <div className="card-foot"><button className="button secondary small" onClick={more}>Show more</button></div> : null}</>;
}

function JobList({ snapshot, jobs, tracks, start, returnTo, onAdd }: { snapshot: JobsSnapshot; jobs: JobsController; tracks: SearchTrack[]; start?: Tab; returnTo?: string; onAdd: (job?: Partial<JobInput>) => void }) {
  const [filter, setFilter] = useState(() => ({ ...remembered, ...start ? { tab: start } : {}, ...tracks.some(track => track.id === remembered.track) ? {} : { track: '' } }));
  const [undoable, setUndoable] = useState<Record<string, JobSummary['stage']>>({});
  const update = (patch: Partial<typeof filter>) => { setFilter(previous => ({ ...previous, ...patch })); setUndoable({}); };
  useEffect(() => { remembered = filter; }, [filter]);
  const { tab, track } = filter, text = useDeferredValue(filter.text);
  const view = tab === 'scout' ? 'best' : tab;
  const counts = useMemo(() => ({ best: snapshot.jobs.filter(job => inView(job, 'best')).length, all: snapshot.jobs.filter(job => inView(job, 'all')).length, dismissed: snapshot.jobs.filter(job => inView(job, 'dismissed')).length }), [snapshot.jobs]);
  // Jobs dismissed just now keep their place in the list, so Undo appears where the user clicked.
  const list = useMemo(() => searchJobs(snapshot.jobs.map(job => undoable[job.id] && job.stage === 'dismissed' && view !== 'dismissed' ? { ...job, stage: undoable[job.id] } : job), { view, track, text }), [snapshot.jobs, undoable, view, track, text]);
  const byId = useMemo(() => new Map(snapshot.jobs.map(job => [job.id, job])), [snapshot.jobs]);
  const { count, more } = useShown(Math.max(pageSize, returnTo ? Math.ceil((list.findIndex(job => job.id === returnTo) + 1) / pageSize) * pageSize : 0), `${view}|${track}|${text}`);
  const returned = useRef(false);
  useEffect(() => {
    if (!returnTo || returned.current) return;
    returned.current = true;
    const link = document.getElementById(`open-${returnTo}`);
    link?.scrollIntoView({ block: 'center' }); link?.focus({ preventScroll: true });
  }, [returnTo]);
  const dismiss = (job: JobSummary) => jobs.change(job.id, { stage: 'dismissed' }).then(saved => { if (saved) focusSoon(`undo-${job.id}`); });
  const restore = (job: JobSummary) => jobs.change(job.id, { stage: undoable[job.id] ?? 'new' }).then(saved => {
    if (!saved) return;
    setUndoable(({ [job.id]: _, ...rest }) => rest); focusSoon(view === 'dismissed' ? 'list-title' : `open-${job.id}`);
  });
  const newLeads = snapshot.leads.filter(lead => lead.status === 'new').length;
  const running = snapshot.run?.status === 'running', filtered = !!(text || track);
  return <section className="card" aria-labelledby="list-title"><header className="card-head"><h2 className="card-title" id="list-title" tabIndex={-1}>{tab === 'scout' ? 'Companies and posts' : 'Your jobs'}</h2><button className="button secondary small" onClick={() => onAdd()}><Plus />Add a job</button></header>
    <div className="tabs" role="group" aria-label="Show">{tabs.map(([id, label]) => <button key={id} aria-pressed={tab === id} onClick={() => update({ tab: id })}>{label}<span>{id === 'scout' ? newLeads : counts[id]}</span></button>)}</div>
    {tab === 'scout' ? <Leads leads={snapshot.leads} jobs={jobs} onAdd={onAdd} /> : <>
      {snapshot.jobs.length ? <div className="filter-bar"><input type="search" aria-label="Search title, company or place" placeholder="Search title, company or place" value={filter.text} onChange={event => update({ text: event.target.value })} />
        {tracks.length > 1 ? <div className="select"><select aria-label="Search track" value={track} onChange={event => update({ track: event.target.value })}><option value="">All tracks</option>{tracks.map(item => <option key={item.id} value={item.id}>{trackNames(item).name}</option>)}</select><ChevronDown /></div> : null}</div> : null}
      <p className="visually-hidden" role="status">{filtered ? `${counted(list.length, 'job')} found` : ''}</p>
      {list.length ? <ul className="rows">{list.slice(0, count).map(shown => { const job = byId.get(shown.id)!; return <JobRow key={job.id} job={job} jobs={jobs} working={snapshot.working[job.id]} undo={job.id in undoable}
        onDismiss={() => { setUndoable(previous => ({ ...previous, [job.id]: job.stage })); void dismiss(job); }} onRestore={() => { void restore(job); }} />; })}</ul>
        : <div className="list-empty"><p>{filtered ? 'No jobs match these filters.' : view === 'dismissed' ? 'Jobs you dismiss are kept here.' : view === 'best' && counts.all ? running ? 'Karva is checking the best jobs now. They appear here one by one.' : 'No checked job fits well yet. Look at all jobs, or search again later.' : running ? 'Karva is searching. Jobs appear here soon.' : 'No jobs yet. Start a search, or add a job you found yourself.'}</p>
          {filtered ? <button className="button secondary small" onClick={() => update({ text: '', track: '' })}>Clear filters</button> : view === 'best' && counts.all ? <button className="button secondary small" onClick={() => update({ tab: 'all' })}>Show all {counts.all.toLocaleString('en-GB')} jobs</button> : null}</div>}
      {list.length > count ? <div className="card-foot actions"><button className="button secondary small" onClick={() => { const next = list[count]; more(); focusSoon(`open-${next.id}`); }}>Show more</button><span className="helper">{count} of {list.length.toLocaleString('en-GB')} shown</span></div> : null}</>}
  </section>;
}

export function JobsLoading({ jobs, title }: { jobs: JobsController; title: string }) {
  return <div className="page"><PageIntro title={title}>{jobs.loadError ? 'Your jobs could not be opened.' : 'Opening your jobs.'}</PageIntro>
    {jobs.loadError ? <Notice tone="error">{jobs.loadError} <button className="link" onClick={() => { void jobs.refresh(); }}>Try again</button></Notice> : <div className="loading" role="status" aria-label="Loading jobs"><div className="card" /></div>}</div>;
}
/** The list stays usable when one refresh fails; this says that it may be old. */
export function LoadProblem({ jobs }: { jobs: JobsController }) {
  return jobs.loadError ? <Notice tone="error">Karva couldn’t update this page. {jobs.loadError} <button className="link" onClick={() => { void jobs.refresh(); }}>Try again</button></Notice> : null;
}

export function JobsPage({ controller, jobs, start, returnTo }: { controller: WorkspaceController; jobs: JobsController; start?: 'scout'; returnTo?: string }) {
  const adding = useAddJob();
  const workspace = controller.workspace!, { snapshot } = jobs;
  if (!snapshot) return <JobsLoading jobs={jobs} title="Jobs" />;
  const tracks = (workspace.draft?.tracks ?? []).filter(track => track.enabled && track.approved);
  return <div className="page">
    <PageIntro title="Jobs">Jobs that fit your profile, best first.</PageIntro>
    <LoadProblem jobs={jobs} />
    <SearchStatus jobs={jobs} snapshot={snapshot} workspace={workspace} />
    <OldChecks snapshot={snapshot} />
    <div className="columns jobs"><JobList snapshot={snapshot} jobs={jobs} tracks={tracks} start={start} returnTo={returnTo} onAdd={adding.show} /><OtherSites tracks={tracks} onAdd={() => adding.show()} /></div>
    {adding.value ? <AddJob value={adding.value} onChange={adding.setValue} jobs={jobs} onClose={adding.close} onDone={adding.done} /> : null}
  </div>;
}
