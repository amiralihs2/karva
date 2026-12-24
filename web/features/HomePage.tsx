import { Activity, ArrowRight, Check, ChevronRight, FileText, Sparkles } from 'lucide-react';
import type { Profile, Workspace } from '../../src/domain.ts';
import type { JobsSnapshot } from '../../src/jobs/types.ts';
import { setupProgress, sharedTrackFilters, trackFilters, trackNames } from '../../src/facts.ts';
import { FactReview } from '../components/FactReview.tsx';
import { focusSoon, Notice, PageIntro } from '../components/Primitives.tsx';
import { TrackBadge } from '../components/TrackBadge.tsx';
import { HomeJobs, homeJobs } from '../components/HomeJobs.tsx';
import { counted } from '../jobs.ts';
import type { JobsController } from '../useJobs.ts';
import type { WorkspaceController } from '../useWorkspace.ts';

const timeFormat = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
const shortDayFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'Europe/Berlin' });
const dayFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Berlin' });

function SearchTracks({ controller, draft }: { controller: WorkspaceController; draft?: Profile }) {
  const tracks = draft?.tracks ?? [];
  const drafts = tracks.filter(track => track.enabled && !track.approved);
  const shared = sharedTrackFilters(tracks);
  const disabled = controller.busy || controller.running;
  const approve = (id?: string) => {
    if (!draft) return;
    void controller.saveProfile({ ...draft, tracks: tracks.map(track => track.enabled && (!id || track.id === id) ? { ...track, approved: true } : track) }).then(saved => { if (saved) focusSoon(id ? `track-${id}` : 'home-tracks-title'); });
  };
  return <section className="card" aria-labelledby="home-tracks-title">
    <header className="card-head">
      <div><h2 className="card-title" id="home-tracks-title" tabIndex={-1}>Search tracks</h2>{shared ? <p>{shared}</p> : null}</div>
      {drafts.length > 1 ? <button className="button secondary small" onClick={() => approve()} disabled={disabled}>Approve all</button> : null}
    </header>
    {tracks.length ? <ul className="rows">{tracks.map(track => { const { name, german } = trackNames(track); return <li key={track.id} id={`track-${track.id}`} tabIndex={-1} className="track-item"><div className="track-row">
      <strong>{name}</strong><span lang="de">{german}</span><TrackBadge track={track} />
      {track.enabled && !track.approved ? <button className="icon-button" title="Approve track" aria-label={`Approve ${name}`} disabled={disabled} onClick={() => approve(track.id)}><Check /></button> : <span />}
      {shared ? null : <p className="filters">{trackFilters(track)}</p>}</div></li>; })}</ul> : <p className="card-empty">{draft ? 'No search tracks yet. Add one to shape your search.' : 'Search tracks appear after Karva analyses your CV.'}</p>}
    {draft ? <footer className="card-note"><span>{drafts.length ? 'Approve the tracks you want Karva to search for.' : 'Karva searches for jobs in your approved tracks.'}</span>
      <a className="link" href="#/tracks">Edit search tracks <ChevronRight /></a></footer> : null}
  </section>;
}

function RecentActivity({ workspace }: { workspace: Workspace }) {
  const { document, run, draft } = workspace;
  const activeRun = run && run.documentId === document?.id ? run : undefined;
  const ready = activeRun?.status === 'completed' ? activeRun.events.at(-1) : undefined;
  const events = document ? [{ at: document.createdAt, message: 'CV imported', icon: FileText }] : [];
  if (draft && draft.documentId === document?.id) events.push({ at: ready?.at ?? draft.createdAt, message: 'Profile and tracks drafted', icon: Sparkles });
  if (activeRun && activeRun.status !== 'completed') {
    const latest = activeRun.events.at(-1);
    if (latest) events.push({ ...latest, icon: Activity });
  }
  const days = [...new Set(events.map(({ at }) => dayFormat.format(new Date(at))))];
  const activityDay = days.length === 1 ? shortDayFormat.format(new Date(events[0].at)) : undefined;
  return <section className="card" aria-labelledby="home-activity-title">
    <header className="card-head"><h2 className="card-title" id="home-activity-title">Activity</h2>
      {activityDay ? <span className="caption">{activityDay}</span> : null}
    </header>
    {events.length ? <ol className={`activity ${activityDay ? '' : 'several-days'}`}>{events.map(({ at, message, icon: Icon }) => <li key={`${at}-${message}`}><span className="tile"><Icon /></span><span>{message}</span><time dateTime={at}>{activityDay ? '' : `${dayFormat.format(new Date(at))} · `}{timeFormat.format(new Date(at))}</time></li>)}</ol>
      : <p className="card-empty">Nothing yet. Activity appears when Karva works for you.</p>}
  </section>;
}

function nextStep(workspace: Workspace, running: boolean, snapshot?: JobsSnapshot) {
  const { imported, pending, profileAccepted, draftTracks, tracksReady } = setupProgress(workspace);
  if (running) return 'Karva is reading your CV.';
  if (!imported) return workspace.document ? 'Your CV is imported. Next, let Karva analyse it.' : 'Start by importing your CV.';
  if (pending) return `${pending} ${pending === 1 ? 'fact' : 'facts'} left to check.`;
  if (!profileAccepted) return 'All facts are checked. Accept your profile to finish.';
  if (draftTracks) return `${draftTracks} search ${draftTracks === 1 ? 'track' : 'tracks'} waiting for your approval.`;
  if (tracksReady && snapshot?.run) {
    const { best, due, leads } = homeJobs(snapshot);
    const news = [best.length ? counted(best.length, 'new match', 'new matches') : '', due.length ? `${counted(due.length, 'next step')} due` : '', leads.length ? counted(leads.length, 'new lead') : ''].filter(Boolean);
    return news.length ? `${news.join(', ')}.` : 'Nothing new right now.';
  }
  return tracksReady ? 'Your profile and search tracks are ready.' : 'Your profile is ready. Add a search track next.';
}

export function HomePage({ controller, jobs }: { controller: WorkspaceController; jobs: JobsController }) {
  const workspace = controller.workspace!;
  const { draft, document } = workspace;
  const currentDraft = document && draft?.documentId === document.id ? draft : undefined;
  const progress = setupProgress(workspace);
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
  return <div className="page">
    <PageIntro title={hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'}>{nextStep(workspace, controller.running, jobs.snapshot)}</PageIntro>
    {controller.error ? <Notice tone="error">{controller.error}</Notice> : null}
    {jobs.snapshot && (progress.tracksReady && progress.profileAccepted || jobs.snapshot.jobs.length) ? <HomeJobs snapshot={jobs.snapshot} /> : null}
    {currentDraft && document ? <FactReview key={currentDraft.id} controller={controller} draft={currentDraft} document={document}>
      <a className="link quiet end" href="#/profile">See all facts <ArrowRight /></a></FactReview>
      : <section className="card"><header className="card-head"><div><h2 className="card-title">{controller.running ? 'Reading your CV' : document ? 'Build your profile' : 'Start with your CV'}</h2>
        <p>{controller.running ? 'Karva is finding facts and checking each one against your CV.' : document ? 'ChatGPT turns your CV into a profile and suggests search tracks. You check everything.' : 'Karva reads your CV and suggests facts and search tracks for you to check.'}</p></div>
        <a className="button primary" href="#/profile">{controller.running ? 'Watch progress' : document ? 'Analyse CV' : 'Import CV'} <ArrowRight /></a></header>
      </section>}
    <div className="columns"><SearchTracks controller={controller} draft={currentDraft} /><RecentActivity workspace={workspace} /></div>
  </div>;
}
