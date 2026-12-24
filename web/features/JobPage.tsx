import { useEffect } from 'react';
import { ArrowLeft, ArrowUpRight, Bookmark, Undo2, X } from 'lucide-react';
import { ApplyPanel, History, Requirements, Tracking } from '../components/JobPanels.tsx';
import { CvCheck } from '../components/CvCheck.tsx';
import { Documents } from '../components/Documents.tsx';
import { Score, VerdictBadge } from '../components/JobParts.tsx';
import { Notice, PageIntro } from '../components/Primitives.tsx';
import { jobAge, sourceName, stageLabels, webUrl } from '../jobs.ts';
import { useJobDetail, type JobsController } from '../useJobs.ts';
import type { WorkspaceController } from '../useWorkspace.ts';
import { JobsLoading, LoadProblem } from './JobsPage.tsx';

export function JobPage({ id, controller, jobs }: { id: string; controller: WorkspaceController; jobs: JobsController }) {
  const { detail, error, reload } = useJobDetail(id, jobs), { snapshot } = jobs;
  const title = detail?.job.title;
  useEffect(() => { if (title) document.title = `Karva · ${title}`; }, [title]);
  const back = <a className="link quiet" href="#/jobs"><ArrowLeft />All jobs</a>;
  if (error && (error.missing || !detail)) return <div className="page">{back}<PageIntro title={error.missing ? 'Job not found' : 'Job'}>{error.missing ? 'This job isn’t in Karva any more.' : 'This job could not be opened.'}</PageIntro>
    {error.missing ? null : <Notice tone="error">{error.message} <button className="link" onClick={() => { void reload(); }}>Try again</button></Notice>}</div>;
  if (!detail || !snapshot) return <JobsLoading jobs={jobs} title="Job" />;
  const { job } = detail, url = webUrl(job.url), name = `job:${id}`, busy = jobs.busy(name), working = snapshot.working[id];
  const change = (stage: 'new' | 'saved' | 'dismissed') => { void jobs.change(id, { stage }).then(saved => { if (saved) void reload(); }); };
  const links = [...url ? [{ source: job.source, url }] : [], ...job.alsoOn.flatMap(item => { const safe = webUrl(item.url); return safe ? [{ source: item.source, url: safe }] : []; })];
  return <div className="page">
    <div className="job-header">{back}<PageIntro title={job.title}>{[job.company, job.location, job.remote && !/remote/i.test(job.location) ? 'Remote' : '', jobAge(job)].filter(Boolean).join(' · ')}</PageIntro></div>
    <LoadProblem jobs={jobs} />
    <section className="card" aria-label="Result"><div className="job-result"><Score match={job.match} large /><div className="job-text"><div className="job-badges"><VerdictBadge verdict={job.match?.verdict} />{job.stage !== 'new' ? <span className="badge">{stageLabels[job.stage]}</span> : null}</div>
      <p>{job.match?.summary ?? 'Check this job to see how it fits your profile.'}</p>{jobs.error(name) ? <p className="job-why failed" role="alert">{jobs.error(name)}</p> : null}</div>
      <div className="actions">{url ? <a className="button secondary" href={url} target="_blank" rel="noreferrer">Open posting<ArrowUpRight /></a> : null}
        {job.stage === 'new' ? <button className="button secondary" disabled={busy} onClick={() => change('saved')}><Bookmark />Save</button> : null}
        {job.stage === 'new' || job.stage === 'saved' ? <button className="button ghost" disabled={busy} onClick={() => change('dismissed')}><X />Dismiss</button> : null}
        {job.stage === 'dismissed' ? <button className="button secondary" disabled={busy} onClick={() => change('new')}><Undo2 />Bring back</button> : null}</div></div></section>
    <div className="columns">
      <div className="stack-cards">
        <Requirements detail={detail} jobs={jobs} working={working === 'matching'} />
        <Documents detail={detail} snapshot={snapshot} jobs={jobs} reload={reload} />
        <CvCheck detail={detail} jobs={jobs} working={working === 'matching'} />
        <section className="card" aria-labelledby="posting-title"><header className="card-head"><div><h2 className="card-title" id="posting-title">Full posting</h2><p>{links.length ? <>From {links.map((link, index) => <span key={link.url}>{index ? ', ' : ''}<a href={link.url} target="_blank" rel="noreferrer">{sourceName(link.source)}</a></span>)}</> : sourceName(job.source)}</p></div></header>
          <div className="card-body"><details className="source-details flush"><summary>Show the text</summary><div className="posting-text" lang={job.match?.postingLanguage === 'German' ? 'de' : undefined}>{job.description}</div></details></div></section>
      </div>
      <div className="stack-cards"><ApplyPanel detail={detail} jobs={jobs} facts={controller.workspace!.accepted?.facts ?? []} reload={reload} /><Tracking detail={detail} jobs={jobs} reload={reload} /><History detail={detail} companies={snapshot.companies} /></div>
    </div>
  </div>;
}
