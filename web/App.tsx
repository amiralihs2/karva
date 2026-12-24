import { useEffect, useRef, useState } from 'react';
import { Shell, pageLabels, type Page } from './components/Shell.tsx';
import { UpdateCard } from './components/UpdateCard.tsx';
import { Dialog, Notice, PageIntro } from './components/Primitives.tsx';
import { ApplicationsPage } from './features/ApplicationsPage.tsx';
import { HomePage } from './features/HomePage.tsx';
import { JobPage } from './features/JobPage.tsx';
import { JobsPage } from './features/JobsPage.tsx';
import { ProfilePage } from './features/ProfilePage.tsx';
import { TracksPage } from './features/TracksPage.tsx';
import { SettingsPage } from './features/SettingsPage.tsx';
import { WritingPage } from './features/WritingPage.tsx';
import { api } from './api.ts';
import { hasUnsaved } from './unsaved.ts';
import { useJobs } from './useJobs.ts';
import { useUpdates } from './useUpdates.ts';
import { useWorkspace } from './useWorkspace.ts';

type Route = { page: Page; detail?: string };
const currentRoute = (): Route => {
  const [path, detail] = location.hash.slice(2).split('/');
  return Object.hasOwn(pageLabels, path) ? { page: path as Page, detail: detail || undefined } : { page: 'home' };
};
export function App() {
  const [{ route, previous }, setRoutes] = useState<{ route: Route; previous?: Route }>(() => ({ route: currentRoute() }));
  const [leaving, setLeaving] = useState<string>();
  const controller = useWorkspace();
  const updates = useUpdates();
  const jobs = useJobs(!!controller.workspace);
  const { setError } = controller, { clearErrors, refresh: refreshJobs } = jobs;
  const here = useRef(location.hash), leave = useRef(false);
  useEffect(() => {
    const change = () => {
      if (hasUnsaved() && !leave.current) {
        const target = location.hash;
        if (target === here.current) return;
        // The address already changed; put it back while the user decides.
        history.replaceState(null, '', here.current || '#/home');
        setLeaving(target); return;
      }
      leave.current = false; here.current = location.hash;
      setRoutes(({ route }) => ({ route: currentRoute(), previous: route })); setError(''); clearErrors(); window.scrollTo(0, 0);
    };
    const close = (event: BeforeUnloadEvent) => { if (hasUnsaved()) event.preventDefault(); };
    window.addEventListener('hashchange', change); window.addEventListener('beforeunload', close);
    return () => { window.removeEventListener('hashchange', change); window.removeEventListener('beforeunload', close); };
  }, [setError, clearErrors]);
  const { page, detail } = route;
  useEffect(() => { document.title = `Karva · ${pageLabels[page]}`; }, [page, detail]);
  // A new profile, track or account changes what can be searched, so the job data is read again.
  const { workspace } = controller;
  const setup = JSON.stringify([workspace?.accepted?.revision, workspace?.accepted?.id, workspace?.draft?.revision, workspace?.connection.connected, workspace?.connection.model]);
  useEffect(() => { if (workspace) void refreshJobs(); }, [setup, !!workspace, refreshJobs]);
  return <Shell page={page} updateReady={updates.status?.state === 'available'} connection={workspace?.connection} busy={controller.busy || controller.running} onDisconnect={() => controller.perform(() => api('/auth/disconnect', { method: 'POST' }))}>
    {!workspace ? <div className="page"><PageIntro title={pageLabels[page]}>Opening your private workspace.</PageIntro>
      {controller.error ? <Notice tone="error">{controller.error} <button className="link" onClick={() => { void controller.refresh().catch(error => setError(error.message)); }}>Retry</button></Notice> : <div className="columns loading" role="status" aria-label="Loading workspace"><div className="card" /><div className="card" /></div>}</div>
      // Nothing can be saved while an update installs, so nothing editable is shown.
      : updates.working || updates.replaced ? <div className="page"><PageIntro title="Updating Karva">Your data is backed up first.</PageIntro><UpdateCard updates={updates} /></div>
      : page === 'home' ? <HomePage controller={controller} jobs={jobs} />
      : page === 'jobs' ? detail && detail !== 'scout' ? <JobPage key={detail} id={detail} controller={controller} jobs={jobs} />
        : <JobsPage key={detail ?? 'jobs'} controller={controller} jobs={jobs} start={detail === 'scout' ? 'scout' : undefined} returnTo={previous?.page === 'jobs' && previous.detail !== 'scout' ? previous.detail : undefined} />
      : page === 'applications' ? <ApplicationsPage jobs={jobs} />
      : page === 'writing' ? <WritingPage jobs={jobs} />
      : page === 'profile' ? <ProfilePage controller={controller} />
      : page === 'tracks' ? <TracksPage controller={controller} /> : <SettingsPage controller={controller} updates={updates} jobs={jobs} />}
    {leaving ? <Dialog title="Leave without saving?" onClose={() => setLeaving(undefined)}><p>Your changes on this page are not saved yet.</p>
      <div className="actions"><button className="button secondary" onClick={() => { leave.current = true; setLeaving(undefined); location.hash = leaving; }}>Leave without saving</button><button className="button primary" onClick={() => setLeaving(undefined)}>Stay here</button></div></Dialog> : null}
  </Shell>;
}
