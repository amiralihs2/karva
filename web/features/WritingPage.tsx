import { useState } from 'react';
import { ArrowLeft, Copy, Plus } from 'lucide-react';
import type { PromptKind, WritingPrompt } from '../../src/jobs/types.ts';
import { api } from '../api.ts';
import { Dialog, focusSoon, Notice, PageIntro } from '../components/Primitives.tsx';
import { useUnsaved } from '../unsaved.ts';
import type { JobsController } from '../useJobs.ts';
import { JobsLoading, LoadProblem } from './JobsPage.tsx';

type Editing = { id?: string; name: string; text: string };
const kinds: Record<PromptKind, { title: string; description: string }> = {
  cv: { title: 'CV prompts', description: 'How Karva adapts your CV to a job.' },
  letter: { title: 'Cover letter prompts', description: 'How Karva writes your cover letter.' },
};

function PromptForm({ kind, start, jobs, onClose }: { kind: PromptKind; start: Editing; jobs: JobsController; onClose: (id?: string) => void }) {
  const [value, setValue] = useState(start);
  const [problem, setProblem] = useState('');
  const name = `prompt:${kind}`;
  useUnsaved(value.name !== start.name || value.text !== start.text);
  const save = async () => {
    const input = { name: value.name.trim(), text: value.text.trim() };
    if (!input.name) { setProblem('Give the prompt a name.'); return; }
    if (input.text.length < 20) { setProblem('Write at least 20 characters.'); return; }
    const saved = await jobs.act(name, () => start.id ? api<WritingPrompt>(`/prompts/${start.id}`, { method: 'PATCH', body: input }) : api<WritingPrompt>('/prompts', { method: 'POST', body: { kind, ...input } }));
    if (saved) onClose(saved.id);
  };
  return <form className="prompt-form stack" onSubmit={event => { event.preventDefault(); void save(); }}>
    <div className="field"><label htmlFor={`${kind}-name`}>Name</label><input id={`${kind}-name`} autoFocus value={value.name} maxLength={60} onChange={event => { setProblem(''); setValue({ ...value, name: event.target.value }); }} /></div>
    <div className="field"><label htmlFor={`${kind}-text`}>What Karva should do</label><textarea id={`${kind}-text`} className="tall" value={value.text} maxLength={6000} placeholder={kind === 'cv' ? 'e.g. Put my data projects first and keep every line short.' : 'e.g. Write warmly and directly. Start with why this team interests me.'} onChange={event => { setProblem(''); setValue({ ...value, text: event.target.value }); }} /><p className="helper">{value.text.length.toLocaleString('en-GB')} of 6,000 characters</p></div>
    {problem || jobs.error(name) ? <Notice tone="error">{problem || jobs.error(name)}</Notice> : null}
    <div className="actions"><button className="button primary" disabled={jobs.busy(name)}>Save prompt</button><button type="button" className="button ghost" onClick={() => onClose(start.id)}>Cancel</button></div>
  </form>;
}

function PromptList({ kind, prompts, jobs }: { kind: PromptKind; prompts: WritingPrompt[]; jobs: JobsController }) {
  const [editing, setEditing] = useState<Editing>();
  const [removing, setRemoving] = useState<WritingPrompt>();
  const { title, description } = kinds[kind];
  const close = (id?: string) => { setEditing(undefined); focusSoon(id ? `prompt-${id}` : `${kind}-title`); };
  const copyName = (name: string) => `${name.slice(0, 53)} (copy)`;
  return <section className="card" aria-labelledby={`${kind}-title`}><header className="card-head"><div><h2 className="card-title" id={`${kind}-title`} tabIndex={-1}>{title}</h2><p>{description}</p></div>
    <button className="button secondary small" disabled={!!editing} onClick={() => setEditing({ name: '', text: '' })}><Plus />New prompt</button></header>
    <ul className="rows">{editing && !editing.id ? <li><PromptForm kind={kind} start={editing} jobs={jobs} onClose={close} /></li> : null}
      {prompts.map(prompt => { const name = `prompt:${prompt.id}`, busy = jobs.busy(name); return <li key={prompt.id} id={`prompt-${prompt.id}`} tabIndex={-1}>
        {editing?.id === prompt.id ? <PromptForm kind={kind} start={editing} jobs={jobs} onClose={close} /> : <div className="prompt-item"><div className="prompt-name"><strong>{prompt.name}</strong>{prompt.isDefault ? <span className="badge approved">Used by default</span> : null}{prompt.builtin ? <span className="badge">Built in</span> : null}</div>
          <div className="actions">{prompt.isDefault ? null : <button className="button ghost small" disabled={busy} aria-label={`Use ${prompt.name} by default`} onClick={() => { void jobs.act(name, () => api(`/prompts/${prompt.id}/default`, { method: 'POST', body: {} })).then(() => focusSoon(`prompt-${prompt.id}`)); }}>Use by default</button>}
            <button className="button ghost small" disabled={!!editing} aria-label={`Make a copy of ${prompt.name}`} onClick={() => setEditing({ name: copyName(prompt.name), text: prompt.text })}><Copy />Make a copy</button>
            {prompt.builtin ? null : <><button className="button ghost small" disabled={!!editing} aria-label={`Edit ${prompt.name}`} onClick={() => setEditing({ id: prompt.id, name: prompt.name, text: prompt.text })}>Edit</button>
              <button className="button ghost small danger" disabled={busy} aria-label={`Delete ${prompt.name}`} onClick={() => setRemoving(prompt)}>Delete</button></>}</div>
          <details className="source-details"><summary>Read the prompt</summary><p className="posting-text">{prompt.text}</p></details>
          {jobs.error(name) && !removing ? <Notice tone="error">{jobs.error(name)}</Notice> : null}</div>}</li>; })}</ul>
    {removing ? <Dialog title={`Delete “${removing.name}”?`} error={jobs.error(`prompt:${removing.id}`)} onClose={() => setRemoving(undefined)}><p className="helper">Documents you already wrote with it stay as they are.{removing.isDefault ? ' The built-in prompt becomes the default.' : ''}</p>
      <div className="actions"><button className="button secondary" onClick={() => setRemoving(undefined)}>Cancel</button><button className="button primary" disabled={jobs.busy(`prompt:${removing.id}`)} onClick={() => { void jobs.act(`prompt:${removing.id}`, () => api(`/prompts/${removing.id}`, { method: 'DELETE' })).then(done => { if (done) { setRemoving(undefined); focusSoon(`${kind}-title`); } }); }}>Delete prompt</button></div></Dialog> : null}
  </section>;
}

export function WritingPage({ jobs }: { jobs: JobsController }) {
  const { snapshot } = jobs;
  if (!snapshot) return <JobsLoading jobs={jobs} title="Writing prompts" />;
  return <div className="page">
    <div className="job-header"><a className="link quiet" href="#/settings"><ArrowLeft />Settings</a><PageIntro title="Writing prompts">Tell Karva how your documents should sound and what to put first.</PageIntro></div>
    <LoadProblem jobs={jobs} />
    <Notice>A prompt sets style and focus. It can’t make Karva invent things: every sentence is still checked against the facts you accepted.</Notice>
    {(['cv', 'letter'] as const).map(kind => <PromptList key={kind} kind={kind} prompts={snapshot.prompts.filter(prompt => prompt.kind === kind)} jobs={jobs} />)}
  </div>;
}
