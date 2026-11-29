import { useCallback, useEffect, useState } from 'react';
import type { Profile, Workspace } from '../src/domain.ts';
import { api } from './api.ts';

export function useWorkspace() {
  const [workspace, setWorkspace] = useState<Workspace>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(async () => { const data = await api<Workspace>('/workspace'); setWorkspace(data); return data; }, []);
  useEffect(() => { const abort = new AbortController(); api<Workspace>('/workspace', { signal: abort.signal }).then(setWorkspace).catch(error => { if (!abort.signal.aborted) setError(error.message); }); return () => abort.abort(); }, []);
  const running = workspace?.run?.status === 'running';
  useEffect(() => {
    if (!running) return;
    let stopped = false;
    const poll = async () => { try { const data = await api<Workspace>('/workspace'); if (!stopped) setWorkspace(data); } catch (error) { if (!stopped) setError((error as Error).message); } };
    const timer = window.setInterval(() => { void poll(); }, 1000);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [running]);
  const perform = useCallback(async (operation: () => Promise<unknown>) => {
    setBusy(true); setError('');
    try { await operation(); await refresh(); return true; }
    catch (error) { setError((error as Error).message); return false; }
    finally { setBusy(false); }
  }, [refresh]);
  const saveProfile = (profile: Profile) => perform(() => api('/profile', { method: 'PATCH', body: { id: profile.id, revision: profile.revision, facts: profile.facts.map(({ id, value, status }) => ({ id, value, status })), tracks: profile.tracks } }));
  return { workspace, error, setError, busy, running: !!running, refresh, perform, saveProfile };
}
export type WorkspaceController = ReturnType<typeof useWorkspace>;
