import { useEffect, useState } from 'react';
import { Shell, pageLabels, type Page } from './components/Shell.tsx';
import { Notice } from './components/Primitives.tsx';
import { HomePage } from './features/HomePage.tsx';
import { ProfilePage } from './features/ProfilePage.tsx';
import { TracksPage } from './features/TracksPage.tsx';
import { SettingsPage } from './features/SettingsPage.tsx';
import { api } from './api.ts';
import { useWorkspace } from './useWorkspace.ts';

const currentPage = (): Page => {
  const path = location.hash.slice(2);
  return Object.hasOwn(pageLabels, path) ? path as Page : 'home';
};
export function App() {
  const [page, setPage] = useState(currentPage);
  const controller = useWorkspace();
  const { setError } = controller;
  useEffect(() => {
    const change = () => { setPage(currentPage()); setError(''); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, [setError]);
  useEffect(() => { document.title = `Karva · ${pageLabels[page]}`; }, [page]);
  return <Shell page={page} connection={controller.workspace?.connection} busy={controller.busy || controller.running} onDisconnect={() => controller.perform(() => api('/auth/disconnect', { method: 'POST' }))}>
    {!controller.workspace ? <><header className="page-heading"><h1>{pageLabels[page]}</h1><p>Opening your private workspace.</p></header>
      {controller.error ? <Notice error>{controller.error}<button className="text-button" onClick={() => { void controller.refresh().catch(error => setError(error.message)); }}>Retry</button></Notice> : <div className="loading-layout" role="status" aria-label="Loading workspace"><div /><div /></div>}</>
      : page === 'home' ? <HomePage controller={controller} />
      : page === 'profile' ? <ProfilePage controller={controller} />
      : page === 'tracks' ? <TracksPage controller={controller} /> : <SettingsPage controller={controller} />}
  </Shell>;
}
