import { useCallback, useEffect, useState } from 'react';
import type { UpdateStatus } from '../src/domain.ts';
import { api } from './api.ts';

export function useUpdates() {
  const [status, setStatus] = useState<UpdateStatus>();
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const [replaced, setReplaced] = useState(false);
  const active = status?.state === 'installing' || status?.state === 'restarting' || status?.state === 'checking';
  useEffect(() => {
    if (replaced) return;
    let stopped = false;
    // While Karva restarts it does not answer; the last status stays on screen until the new version opens.
    const read = () => { api<UpdateStatus>('/update').then(next => { if (!stopped) setStatus(next); }).catch(error => {
      // The restarted server has a new private link, so this page can no longer reach it. The Mac app opens the new one.
      if (stopped || (error as { status?: number }).status !== 401) return;
      setReplaced(true);
      (window as { webkit?: { messageHandlers?: { karva?: { postMessage: (text: string) => void } } } }).webkit?.messageHandlers?.karva?.postMessage('reconnect');
    }); };
    read();
    const timer = window.setInterval(read, active ? 1000 : 10 * 60_000);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [active, replaced]);
  const check = useCallback(async () => {
    setChecking(true); setError('');
    try { setStatus(await api<UpdateStatus>('/update/check', { method: 'POST' })); }
    catch (error) { setError((error as Error).message); }
    finally { setChecking(false); }
  }, []);
  const install = useCallback(async (commit: string) => {
    setError('');
    try { setStatus(await api<UpdateStatus>('/update/install', { method: 'POST', body: { commit } })); }
    catch (error) { setError((error as Error).message); }
  }, []);
  useEffect(() => {
    const listener = () => { void check(); };
    window.addEventListener('karva-check-updates', listener);
    return () => window.removeEventListener('karva-check-updates', listener);
  }, [check]);
  const working = !replaced && (status?.state === 'installing' || status?.state === 'restarting');
  return { status, error, checking, replaced, working, check, install };
}
export type UpdateController = ReturnType<typeof useUpdates>;
