import { useState } from 'react';
import { ArrowUpRight, ChevronDown } from 'lucide-react';
import type { SearchTrack } from '../../src/domain.ts';
import type { JobsSnapshot, JobSummary, Stage } from '../../src/jobs/types.ts';
import { trackNames } from '../../src/facts.ts';
import { applicationStages, dueState, hasOldChecks, isFresh, jobAge, searchLinks, searchSites, stageLabels, verdictBadges } from '../jobs.ts';
import type { JobsController } from '../useJobs.ts';
import { Notice } from './Primitives.tsx';

type Verdict = keyof typeof verdictBadges;
export function Score({ match, large }: { match?: { score: number; verdict: Verdict }; large?: boolean }) {
  return <span className={`score ${match?.verdict ?? 'none'} ${large ? 'large' : ''}`}>{match ? <><span className="visually-hidden">Score </span>{Math.round(match.score)}<span className="visually-hidden"> of 100</span></> : <span aria-hidden="true">–</span>}</span>;
}
export function VerdictBadge({ verdict }: { verdict?: Verdict }) {
  const [label, tone] = verdict ? verdictBadges[verdict] : ['Not checked yet', ''];
  return <span className={`badge ${tone}`}>{label}</span>;
}
export function JobMeta({ job }: { job: JobSummary }) {
  return <p className="job-meta">{isFresh(job) ? <strong>New</strong> : null}<span>{job.company}</span>{job.location || job.remote ? <span>{[job.location, job.remote && !/remote/i.test(job.location) ? 'remote' : ''].filter(Boolean).join(', ')}</span> : null}<span className="age">{jobAge(job)}</span></p>;
}
export function DueBadge({ date }: { date: string }) {
  const { label, due } = dueState(date);
  return <span className={`badge ${due ? 'warning' : ''}`}>{label}</span>;
}
export function OldChecks({ snapshot }: { snapshot: JobsSnapshot }) {
  return hasOldChecks(snapshot.jobs) ? <Notice>Your profile changed, so some checks are old. {snapshot.settings.matchesPerDay ? 'Karva checks these jobs again in the next search.' : 'Open a job to check it again.'}</Notice> : null;
}

/** A menu instead of dragging, so moving an application works the same with mouse, keyboard and touch. */
export function StageSelect({ job, jobs, onMoved, id }: { job: { id: string; title: string; stage: Stage }; jobs: JobsController; onMoved?: () => void; id?: string }) {
  const options: Stage[] = applicationStages.includes(job.stage) ? applicationStages : [job.stage, ...applicationStages];
  return <div className="select small"><select id={id ?? `stage-${job.id}`} aria-label={`Stage of ${job.title}`} value={job.stage} disabled={jobs.busy(`job:${job.id}`)}
    onChange={event => { void jobs.change(job.id, { stage: event.target.value as Stage }).then(saved => { if (saved) onMoved?.(); }); }}>
    {options.map(stage => <option key={stage} value={stage}>{stageLabels[stage]}</option>)}</select><ChevronDown /></div>;
}

/** One search track at a time, so the card stays the same size with any number of tracks. */
export function OtherSites({ tracks, onAdd }: { tracks: SearchTrack[]; onAdd: () => void }) {
  const [chosen, setChosen] = useState('');
  const track = tracks.find(item => item.id === chosen) ?? tracks[0], links = track && searchLinks(track), name = track && trackNames(track).name;
  return <section className="card" aria-labelledby="other-sites-title"><header className="card-head"><div><h2 className="card-title" id="other-sites-title">Search other sites</h2>
    <p>These sites don’t let Karva read their jobs. Open a search here, then paste the good ones into Karva.</p></div></header>
    {links ? <div className="card-body stack">{tracks.length > 1 ? <div className="select"><select aria-label="Search track for other sites" value={track.id} onChange={event => setChosen(event.target.value)}>{tracks.map(item => <option key={item.id} value={item.id}>{trackNames(item).name}</option>)}</select><ChevronDown /></div> : <strong className="site-track">{name}</strong>}
      <ul className="sites">{searchSites.map(site => <li key={site.id}><a className="link" href={links[site.id]} target="_blank" rel="noreferrer" aria-label={`Search ${site.name} for ${name}`}>{site.name}<ArrowUpRight /></a><span>{site.lastDay ? 'last 24 hours' : 'any date'}</span></li>)}</ul></div>
      : <p className="card-empty">Search links appear when you have <a href="#/tracks">approved a search track</a>.</p>}
    <div className="card-foot"><button className="button secondary small" onClick={onAdd}>Paste a job</button></div>
  </section>;
}

/** Keeps long lists fast: only one page of rows is drawn until the user asks for more. */
export function useShown(size: number, resetKey: string) {
  const [state, setState] = useState({ key: resetKey, count: size });
  const count = state.key === resetKey ? state.count : size;
  return { count, more: () => setState({ key: resetKey, count: count + size }) };
}
