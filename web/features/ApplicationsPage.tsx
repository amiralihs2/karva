import { ArrowRight } from 'lucide-react';
import type { JobSummary, Stage } from '../../src/jobs/types.ts';
import { DueBadge, Score, StageSelect } from '../components/JobParts.tsx';
import { focusSoon, PageIntro } from '../components/Primitives.tsx';
import { applicationStages, counted, dueJobs, nextDate, stageLabels } from '../jobs.ts';
import type { JobsController } from '../useJobs.ts';
import { JobsLoading, LoadProblem } from './JobsPage.tsx';

const columns: { id: string; label: string; stages: Stage[]; empty: string }[] = [
  { id: 'saved', label: 'Saved', stages: ['saved'], empty: 'Jobs you save' },
  { id: 'preparing', label: 'Preparing', stages: ['preparing'], empty: 'Jobs with documents in progress' },
  { id: 'applied', label: 'Applied', stages: ['applied'], empty: 'Applications you sent' },
  { id: 'interview', label: 'Interview', stages: ['interview'], empty: 'Interviews' },
  { id: 'offer', label: 'Offer', stages: ['offer'], empty: 'Offers' },
  { id: 'closed', label: 'Closed', stages: ['rejected', 'withdrawn'], empty: 'Rejected or withdrawn' },
];

function Application({ job, jobs, closed }: { job: JobSummary; jobs: JobsController; closed: boolean }) {
  const date = nextDate(job);
  return <li className="application"><div className="application-head"><a className="job-title" href={`#/jobs/${job.id}`}>{job.title}</a>{job.match ? <Score match={job.match} /> : null}</div>
    <p className="job-meta"><span>{job.company}</span>{closed ? <strong>{stageLabels[job.stage]}</strong> : null}</p>
    {job.nextAction || date ? <div className="next-step">{job.nextAction ? <p>{job.nextAction}</p> : null}{date ? <DueBadge date={date} /> : null}</div> : null}
    <StageSelect job={job} jobs={jobs} onMoved={() => focusSoon(`stage-${job.id}`)} />
    {jobs.error(`job:${job.id}`) ? <p className="job-why failed" role="alert">{jobs.error(`job:${job.id}`)}</p> : null}</li>;
}

export function DueList({ due }: { due: JobSummary[] }) {
  return <ul className="rows">{due.map(job => <li key={job.id} className="due-item"><div><a className="job-title" href={`#/jobs/${job.id}`}>{job.nextAction || 'Next step'}</a><p className="job-meta"><span>{job.title}</span><span>{job.company}</span></p></div><DueBadge date={job.nextActionAt!} /></li>)}</ul>;
}

export function ApplicationsPage({ jobs }: { jobs: JobsController }) {
  const { snapshot } = jobs;
  if (!snapshot) return <JobsLoading jobs={jobs} title="Applications" />;
  const mine = snapshot.jobs.filter(job => applicationStages.includes(job.stage)), due = dueJobs(mine);
  const order = (a: JobSummary, b: JobSummary) => (a.nextActionAt ?? '9').localeCompare(b.nextActionAt ?? '9') || b.lastSeenAt.localeCompare(a.lastSeenAt);
  return <div className="page">
    <PageIntro title="Applications">{mine.length ? `${counted(mine.length, 'job')}${due.length ? ` · ${counted(due.length, 'next step')} due` : ''}` : 'Every job you save or apply to appears here.'}</PageIntro>
    <LoadProblem jobs={jobs} />
    {due.length ? <section className="card" aria-labelledby="due-title"><header className="card-head"><h2 className="card-title" id="due-title">Do this next</h2></header><DueList due={due} /></section> : null}
    {mine.length ? <div className="board">{columns.map(column => { const items = mine.filter(job => column.stages.includes(job.stage)).sort(order);
      return <section key={column.id} className={items.length ? '' : 'empty'} aria-labelledby={`column-${column.id}`}><h2 id={`column-${column.id}`}>{column.label}<span>{items.length}</span></h2>
        {items.length ? <ul>{items.map(job => <Application key={job.id} job={job} jobs={jobs} closed={column.id === 'closed'} />)}</ul> : <p className="column-empty">{column.empty}</p>}</section>; })}</div>
      : <section className="card"><header className="card-head"><div><h2 className="card-title">No applications yet</h2><p>Save a job you like. You can then prepare your documents and track each step.</p></div><a className="button primary" href="#/jobs">Look at jobs <ArrowRight /></a></header></section>}
  </div>;
}
