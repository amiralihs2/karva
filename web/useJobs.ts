import { useCallback, useEffect, useRef, useState } from 'react';
import type { Job, JobDetail, JobsSnapshot, Stage } from '../src/jobs/types.ts';
import { api } from './api.ts';

export type JobChange = { stage?: Stage; notes?: string; nextAction?: string; nextActionAt?: string; appliedAt?: string };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function useJobs(ready: boolean) {
  const [snapshot, setSnapshot] = useState<JobsSnapshot>();
  const [loadError, setLoadError] = useState('');
  // Actions are tracked by name, so saving one job never blocks or marks another.
  const [pending, setPending] = useState<string[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const requests = useRef({ sent: 0, shown: 0 });
  const refresh = useCallback(async () => {
    const number = ++requests.current.sent;
    try {
      const data = await api<JobsSnapshot>('/jobs');
      // A slow older answer must not undo a newer one.
      if (number < requests.current.shown) return;
      requests.current.shown = number;
      setSnapshot(previous => same(previous, data) ? previous : data); setLoadError('');
    } catch (error) { if (number >= requests.current.shown) setLoadError((error as Error).message); }
  }, []);
  const active = snapshot?.run?.status === 'running' || Object.keys(snapshot?.working ?? {}).length > 0;
  useEffect(() => {
    if (!ready) return;
    void refresh();
    const focus = () => { if (!document.hidden) void refresh(); };
    window.addEventListener('focus', focus); document.addEventListener('visibilitychange', focus);
    return () => { window.removeEventListener('focus', focus); document.removeEventListener('visibilitychange', focus); };
  }, [ready, refresh]);
  useEffect(() => {
    if (!ready) return;
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, active ? 2000 : 60_000);
    return () => window.clearInterval(timer);
  }, [ready, active, refresh]);
  const act = useCallback(async <T,>(name: string, operation: () => Promise<T>): Promise<T | undefined> => {
    setPending(names => [...names, name]); setErrors(({ [name]: _, ...rest }) => rest);
    try { const result = await operation(); await refresh(); return result; }
    catch (error) { setErrors(previous => ({ ...previous, [name]: (error as Error).message })); return undefined; }
    finally { setPending(names => { const index = names.indexOf(name); return names.filter((_, position) => position !== index); }); }
  }, [refresh]);
  /** Without a name all errors go, as when the page changes. */
  const clearErrors = useCallback((name?: string) => setErrors(previous => !(name ? previous[name] : Object.keys(previous).length) ? previous : name ? (({ [name]: _, ...rest }) => rest)(previous) : {}), []);
  const change = useCallback((id: string, patch: JobChange, name = `job:${id}`) => act(name, () => api<Job>(`/jobs/${id}`, { method: 'PATCH', body: patch })), [act]);
  return { snapshot, loadError, refresh, act, change, clearErrors, busy: (name: string) => pending.includes(name), error: (name: string) => errors[name] ?? '' };
}
export type JobsController = ReturnType<typeof useJobs>;

/** One job with its text and documents. It is read again whenever its row in the job list changes. */
export function useJobDetail(id: string, jobs: JobsController) {
  const [detail, setDetail] = useState<JobDetail>();
  const [error, setError] = useState<{ message: string; missing: boolean }>();
  const number = useRef({ sent: 0, shown: 0 });
  const reload = useCallback(async () => {
    const current = ++number.current.sent;
    try {
      const data = await api<JobDetail>(`/jobs/${id}`);
      if (current < number.current.shown) return;
      number.current.shown = current;
      setDetail(previous => same(previous, data) ? previous : data); setError(undefined);
    } catch (failure) { if (current >= number.current.shown) setError({ message: (failure as Error).message, missing: (failure as { status?: number }).status === 404 }); }
  }, [id]);
  const row = JSON.stringify([jobs.snapshot?.jobs.find(job => job.id === id), jobs.snapshot?.working[id]]);
  useEffect(() => { void reload(); }, [reload, row]);
  return { detail, error, reload };
}

/** After a save the form follows the server again, unless the user typed on while it ran. */
export const afterSave = <T,>(edited: { value: T } | undefined, sent: T) => edited && same(edited.value, sent) ? undefined : edited;
/** A form value that follows the server until the user edits it; polling never replaces typed text. */
export function useEdit<T>(saved: T) {
  const [edited, setEdited] = useState<{ value: T }>();
  const value = edited ? edited.value : saved;
  return { value, dirty: !!edited && !same(edited.value, saved), set: (next: T) => setEdited(same(next, saved) ? undefined : { value: next }), reset: () => setEdited(undefined), saved: (sent: T) => setEdited(previous => afterSave(previous, sent)) };
}
