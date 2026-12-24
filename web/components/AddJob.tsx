import { useState } from 'react';
import type { Job } from '../../src/jobs/types.ts';
import { api } from '../api.ts';
import { clearForm, hasTyped, showForm, webUrl, type JobForms, type JobInput } from '../jobs.ts';
import type { JobsController } from '../useJobs.ts';
import { useUnsaved } from '../unsaved.ts';
import { Dialog } from './Primitives.tsx';

const minimum = 80;

/** The parent keeps the typed text, so closing the dialog by accident loses nothing. Cancel and a saved job clear it. */
export function AddJob({ value, onChange, jobs, onClose, onDone }: { value: JobInput; onChange: (value: JobInput) => void; jobs: JobsController; onClose: () => void; onDone: () => void }) {
  const [tried, setTried] = useState(false);
  const [problem, setProblem] = useState('');
  const set = (patch: Partial<JobInput>) => { setProblem(''); onChange({ ...value, ...patch }); };
  const save = async () => {
    const input = { title: value.title.trim(), company: value.company.trim(), url: value.url.trim(), location: value.location.trim(), description: value.description.trim() };
    if (input.url && !webUrl(input.url)) { setProblem('The link must start with https:// or http://.'); return; }
    if (input.description.length < minimum) { setProblem(`Paste the full job text. Karva needs at least ${minimum} characters.`); return; }
    setTried(true);
    const job = await jobs.act('add', () => api<Job>('/jobs', { method: 'POST', body: input }));
    if (job) { onDone(); location.hash = `#/jobs/${job.id}`; }
  };
  return <Dialog title="Add a job" error={problem || (tried ? jobs.error('add') : '')} onClose={onClose}><form className="stack" onSubmit={event => { event.preventDefault(); void save(); }}>
    <p className="helper">Copy the job from LinkedIn or any other site. Karva saves it and can check it against your profile.</p>
    <div className="field"><label htmlFor="add-title">Job title</label><input id="add-title" value={value.title} maxLength={200} required onChange={event => set({ title: event.target.value })} /></div>
    <div className="form-pair"><div className="field"><label htmlFor="add-company">Company</label><input id="add-company" value={value.company} maxLength={120} required onChange={event => set({ company: event.target.value })} /></div>
      <div className="field"><label htmlFor="add-location">Place (optional)</label><input id="add-location" value={value.location} maxLength={200} onChange={event => set({ location: event.target.value })} /></div></div>
    <div className="field"><label htmlFor="add-url">Link (optional)</label><input id="add-url" inputMode="url" value={value.url} maxLength={2000} placeholder="https://" onChange={event => set({ url: event.target.value })} /></div>
    <div className="field"><label htmlFor="add-description">Job text</label><textarea id="add-description" className="tall" value={value.description} maxLength={30_000} required placeholder="Paste the full text of the posting" onChange={event => set({ description: event.target.value })} /></div>
    <div className="actions"><button type="button" className="button secondary" onClick={onDone}>Cancel</button><button className="button primary" disabled={jobs.busy('add')}>Save job</button></div>
  </form></Dialog>;
}

export function useAddJob() {
  const [state, setState] = useState<JobForms>({ forms: {} });
  useUnsaved(hasTyped(state));
  const { open, forms } = state;
  return {
    value: open === undefined ? undefined : forms[open].value,
    setValue: (value: JobInput) => setState(previous => previous.open === undefined ? previous : { ...previous, forms: { ...previous.forms, [previous.open]: { ...previous.forms[previous.open], value } } }),
    show: (prefill?: Partial<JobInput>) => setState(previous => showForm(previous, prefill)), close: () => setState(({ forms }) => ({ forms })), done: () => setState(clearForm),
  };
}
