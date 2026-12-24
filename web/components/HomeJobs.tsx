import { ArrowRight, Telescope } from 'lucide-react';
import type { JobsSnapshot } from '../../src/jobs/types.ts';
import { DueList } from '../features/ApplicationsPage.tsx';
import { dueJobs, inView, byFit, newLeads } from '../jobs.ts';
import { JobMeta, OldChecks, Score, VerdictBadge } from './JobParts.tsx';

export const homeJobs = (snapshot: JobsSnapshot) => ({
  best: snapshot.jobs.filter(job => job.stage === 'new' && inView(job, 'best')).sort(byFit),
  due: dueJobs(snapshot.jobs), leads: snapshot.leads.filter(lead => lead.status === 'new'),
});

export function HomeJobs({ snapshot }: { snapshot: JobsSnapshot }) {
  const { best, due, leads } = homeJobs(snapshot), running = snapshot.run?.status === 'running';
  return <><OldChecks snapshot={snapshot} /><div className="columns">
    <section className="card" aria-labelledby="home-best-title"><header className="card-head"><div><h2 className="card-title" id="home-best-title">Best new matches</h2>{best.length ? <p>Open a job to see why it fits.</p> : null}</div>
      {best.length ? <a className="button secondary small" href="#/jobs">See all jobs</a> : null}</header>
      {best.length ? <ul className="rows">{best.slice(0, 5).map(job => <li key={job.id} className="job-item brief"><Score match={job.match} /><div className="job-text"><a className="job-title" href={`#/jobs/${job.id}`}>{job.title}</a><JobMeta job={job} /></div><VerdictBadge verdict={job.match?.verdict} /></li>)}</ul>
        : <div className="list-empty flush"><p>{running ? 'Karva is searching now. Good matches appear here.' : snapshot.run ? 'No new matches right now. Karva shows them here after the next search.' : 'Your profile and tracks are ready. Karva can search for jobs now.'}</p><a className={`button ${snapshot.run ? 'secondary' : 'primary'}`} href="#/jobs">{running ? 'Watch progress' : snapshot.run ? 'Open jobs' : 'Find jobs'}<ArrowRight /></a></div>}</section>
    <section className="card" aria-labelledby="home-due-title"><header className="card-head"><h2 className="card-title" id="home-due-title">Next steps</h2></header>
      {due.length ? <DueList due={due.slice(0, 5)} /> : <p className="card-empty">Nothing is due today.</p>}
      {due.length > 5 ? <div className="card-foot"><a className="link" href="#/applications">{due.length - 5} more<ArrowRight /></a></div> : null}
      {leads.length ? <div className="card-note"><span className="state"><Telescope />{newLeads(leads.length)}</span><a className="link" href="#/jobs/scout">Look at them<ArrowRight /></a></div> : null}</section>
  </div></>;
}
