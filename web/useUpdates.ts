import { useCallback, useEffect, useState } from 'react';
import type { UpdateStatus } from '../src/domain.ts';
import { api } from './api.ts';

export function useUpdates() {
  const [status, setStatus] = useState<UpdateStatus>();
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const active = status?.state === 'installing' || status?.state === 'restarting' || status?.state === 'checking';
  useEffect(() => {
    let stopped = false;
    // While Karva restarts it does not answer; the last status stays on screen until the new version opens.
    const read = () => { api<UpdateStatus>('/update').then(next => { if (!stopped) setStatus(next); }).catch(() => {}); };
    read();
    const timer = window.setInterval(read, active ? 1000 : 10 * 60_000);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [active]);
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
  return { status, error, checking, check, install };
}
export type UpdateController = ReturnType<typeof useUpdates>;
