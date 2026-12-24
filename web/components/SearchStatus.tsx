import { useState } from 'react';
import { ArrowRight, Check, FileText, Filter, Globe, ListChecks, LoaderCircle, Search, Square, Telescope } from 'lucide-react';
import type { Workspace } from '../../src/domain.ts';
import type { JobSettings, JobsSnapshot, PipelineStep, SearchRun } from '../../src/jobs/types.ts';
import { ago, beforeKey, counted, isBoard, newLeads, pipelineSteps, providerNames, runNotes, runResult, scoutShares, searchSetup, sourceName } from '../jobs.ts';
import { api } from '../api.ts';
import { keysSaved } from '../keys.ts';
import type { JobsController } from '../useJobs.ts';
import { focusSoon, Notice } from './Primitives.tsx';

const steps: Record<PipelineStep, { icon: typeof Globe; title: string; description: string }> = {
  collect: { icon: Globe, title: 'Reads job sites', description: 'Job sites and career pages.' },
  filter: { icon: Filter, title: 'Keeps what fits', description: 'Only jobs that match your search tracks.' },
  scout: { icon: Telescope, title: 'Looks for more', description: 'Scout finds companies and posts, once a day.' },
  match: { icon: ListChecks, title: 'Checks the best', description: 'Checks each job against your profile.' },
  write: { icon: FileText, title: 'Writes documents', description: 'CV and letter for the top jobs.' },
};
const timeFormat = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });

function progressText(step: PipelineStep, run: SearchRun) {
  const read = run.sources.reduce((sum, source) => sum + source.fetched, 0), kept = run.sources.reduce((sum, source) => sum + source.kept, 0);
  if (step === 'collect' && read) return `${counted(read, 'job')} read`;
  if (step === 'filter' && kept) return `${counted(kept, 'job')} fit your tracks`;
  if (step === 'scout' && run.leads) return newLeads(run.leads);
  if (step === 'match' && run.matched) return `${counted(run.matched, 'job')} checked`;
  return step === 'write' && run.drafted ? `Written for ${counted(run.drafted, 'job')}` : steps[step].description;
}

function Trail({ run }: { run?: SearchRun }) {
  const current = run ? pipelineSteps.indexOf(run.step) : -1;
  return <ol className="trail wide">{pipelineSteps.map((step, index) => { const { icon: Icon, title, description } = steps[step];
    return <li key={step} className={current >= index ? 'reached' : ''} aria-current={current === index ? 'step' : undefined}><span className="tile">{current === index ? <LoaderCircle className="spin" /> : current > index ? <Check /> : <Icon />}</span>
      <div><h3>{title}</h3><p>{run ? progressText(step, run) : description}</p></div></li>; })}</ol>;
}

function Details({ run }: { run: SearchRun }) {
  if (!run.sources.length) return null;
  const saved = keysSaved(), failed = run.sources.map(source => !!source.error || source.status === 'failed'), old = run.sources.map((source, index) => failed[index] && beforeKey(run, source.source, saved));
  return <details className="source-details"><summary>Sources{failed.some((bad, index) => bad && !old[index]) ? ' · some could not be read' : ''}</summary>
    <ul className="source-list">{run.sources.map((source, index) => <li key={`${source.source}-${index}`}><strong>{isBoard(source.source) ? `Career pages on ${providerNames[source.source]}` : sourceName(source.source)}</strong>
      <span>{source.status === 'failed' ? '' : `${source.fetched.toLocaleString('en-GB')} read, ${source.kept.toLocaleString('en-GB')} fit`}{old[index] ? 'You changed or removed the key after this search.' : failed[index] ? <span className="failed">{source.error ?? 'Did not answer.'}</span> : null}</span></li>)}</ul></details>;
}

/** What the user must know or do stays in view; only the table of sources is folded away. */
function Notes({ run, connected }: { run: SearchRun; connected: boolean }) {
  const { stopped, notes, nothingRead } = runNotes(run, connected);
  return <>{stopped ? <Notice tone="warning"><strong>ChatGPT stopped before Karva was done.</strong> {stopped}</Notice> : null}
    {notes.length ? <Notice tone={nothingRead ? 'warning' : undefined}>{notes.length === 1 ? notes[0] : <ul className="notes">{notes.map((note, index) => <li key={index}>{note}</li>)}</ul>}</Notice> : null}</>;
}

export function SearchStatus({ jobs, snapshot, workspace }: { jobs: JobsController; snapshot: JobsSnapshot; workspace: Workspace }) {
  const { run, settings, usedToday } = snapshot;
  const running = run?.status === 'running';
  const first = !run && !settings.automatic;
  const [hourly, setHourly] = useState(true);
  const busy = jobs.busy('search'), setup = searchSetup(workspace);
  const saveHourly = (automatic: boolean) => jobs.act('hourly', () => api<JobSettings>('/jobs/settings', { method: 'PATCH', body: { automatic } }));
  const start = () => jobs.act('search', async () => {
    if (first && hourly) await api('/jobs/settings', { method: 'PATCH', body: { automatic: true } });
    return api<SearchRun>('/jobs/search', { method: 'POST', body: {} });
  }).then(started => { if (started) focusSoon('search-title'); });
  const heading = running ? run.trigger === 'schedule' ? 'Hourly search is running' : 'Searching for jobs' : !run ? 'Find your first jobs' : run.status === 'completed' ? 'Search finished' : run.status === 'cancelled' ? 'Search stopped' : 'Search failed';
  const error = jobs.error('search') || jobs.error('hourly') || jobs.error('cancel');
  return <section className="card" aria-labelledby="search-title">
    <header className="card-head"><div role="status"><h2 className="card-title" id="search-title" tabIndex={-1}>{heading}</h2>
      <p>{running ? 'You can keep using Karva. New jobs appear below.' : !run ? 'Karva reads public job sites and ranks what fits your profile.' : `${ago(run.finishedAt ?? run.startedAt)} · ${runResult(run)}`}</p></div>
      {running ? <button className="button secondary" disabled={jobs.busy('cancel')} onClick={() => { void jobs.act('cancel', () => api('/jobs/search/cancel', { method: 'POST', body: {} })).then(() => focusSoon('search-title')); }}><Square />Stop</button>
        : snapshot.blocked && setup ? <a className="button primary" href={setup.href}>{setup.label}<ArrowRight /></a>
          : <button className="button primary" disabled={busy || !!snapshot.blocked} onClick={() => { void start(); }}>{busy ? <LoaderCircle className="spin" /> : <Search />}Find jobs now</button>}</header>
    <div className="card-body stack">
      {error ? <Notice tone="error">{error}</Notice> : null}
      {snapshot.blocked && !running ? <Notice tone="warning">{snapshot.blocked}</Notice> : null}
      {!workspace.connection.connected && !snapshot.blocked ? <Notice tone="warning">ChatGPT isn’t connected. Karva can find jobs, but can’t check them against your profile. <a href="#/settings">Connect it in Settings</a></Notice> : null}
      {!running && run?.error ? <Notice tone={run.status === 'failed' ? 'error' : undefined}>{run.error}</Notice> : null}
      {run ? <Notes run={run} connected={workspace.connection.connected} /> : null}
      {running || !run ? <Trail run={running ? run : undefined} /> : null}
      <div className="actions"><label className="check"><input type="checkbox" checked={first ? hourly : settings.automatic} disabled={jobs.busy('hourly') || busy} onChange={event => { if (first) setHourly(event.target.checked); else void saveHourly(event.target.checked); }} />Search every hour while Karva is open</label>
        <span className="helper end">{[!running && settings.automatic && snapshot.nextSearchAt ? `Next search at ${timeFormat.format(new Date(snapshot.nextSearchAt))}` : '', run ? `${usedToday.matches} of ${settings.matchesPerDay} checks used today` : `Uses your ChatGPT plan: up to ${counted(settings.matchesPerDay, 'job check')}${settings.draftsPerDay ? ` and documents for ${counted(settings.draftsPerDay, 'job')}` : ''} per day`].filter(Boolean).join(' · ')}</span></div>
      {run ? <Details run={run} /> : null}
    </div>
    <p className="card-note"><span>To check a job, Karva sends ChatGPT the job posting and your accepted facts, without your name and contact data. To write documents, it also sends your name and the text of your CV, but not your contact data. {scoutShares}</span><a className="link" href="#/settings">Limits and sources</a></p>
  </section>;
}
