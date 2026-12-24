import { useEffect, useState } from 'react';
import { Shell, pageLabels, type Page } from './components/Shell.tsx';
import { UpdateCard } from './components/UpdateCard.tsx';
import { Notice, PageIntro } from './components/Primitives.tsx';
import { HomePage } from './features/HomePage.tsx';
import { ProfilePage } from './features/ProfilePage.tsx';
import { TracksPage } from './features/TracksPage.tsx';
import { SettingsPage } from './features/SettingsPage.tsx';
import { api } from './api.ts';
import { useUpdates } from './useUpdates.ts';
import { useWorkspace } from './useWorkspace.ts';

const currentPage = (): Page => {
  const path = location.hash.slice(2);
  return Object.hasOwn(pageLabels, path) ? path as Page : 'home';
};
export function App() {
  const [page, setPage] = useState(currentPage);
  const controller = useWorkspace();
  const updates = useUpdates();
  const { setError } = controller;
  useEffect(() => {
    const change = () => { setPage(currentPage()); setError(''); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, [setError]);
  useEffect(() => { document.title = `Karva · ${pageLabels[page]}`; }, [page]);
  return <Shell page={page} updateReady={updates.status?.state === 'available'} connection={controller.workspace?.connection} busy={controller.busy || controller.running} onDisconnect={() => controller.perform(() => api('/auth/disconnect', { method: 'POST' }))}>
    {!controller.workspace ? <div className="page"><PageIntro title={pageLabels[page]}>Opening your private workspace.</PageIntro>
      {controller.error ? <Notice tone="error">{controller.error} <button className="link" onClick={() => { void controller.refresh().catch(error => setError(error.message)); }}>Retry</button></Notice> : <div className="columns loading" role="status" aria-label="Loading workspace"><div className="card" /><div className="card" /></div>}</div>
      // Nothing can be saved while an update installs, so nothing editable is shown.
      : updates.working || updates.replaced ? <div className="page"><PageIntro title="Updating Karva">Your data is backed up first.</PageIntro><UpdateCard updates={updates} /></div>
      : page === 'home' ? <HomePage controller={controller} />
      : page === 'profile' ? <ProfilePage controller={controller} />
      : page === 'tracks' ? <TracksPage controller={controller} /> : <SettingsPage controller={controller} updates={updates} />}
  </Shell>;
}
