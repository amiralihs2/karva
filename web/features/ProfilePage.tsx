import { useRef, useState } from 'react';
import { Check, FileText, LoaderCircle, RotateCcw, Sparkles, Upload, X } from 'lucide-react';
import type { CvDocument, Fact, Profile } from '../../src/domain.ts';
import { factFields, isUnsupported } from '../../src/facts.ts';
import type { WorkspaceController } from '../useWorkspace.ts';
import { api } from '../api.ts';
import { AiTrail } from '../components/AiTrail.tsx';
import { categories, EditFact, FactReview } from '../components/FactReview.tsx';
import { focusSoon, Notice, PageIntro, Steps } from '../components/Primitives.tsx';

function ImportCv({ controller, onBack, onAnalysisStarted }: { controller: WorkspaceController; onBack?: () => void; onAnalysisStarted: () => void }) {
  const { workspace, busy, running, perform, setError } = controller;
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [reading, setReading] = useState(false);
  const upload = async (file?: File) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.docx') || file.size > 5 * 1024 * 1024) { setError('Choose a DOCX file smaller than 5 MB.'); return; }
    setReading(true);
    try {
      const base64 = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = () => reject(new Error('The file could not be read.')); reader.readAsDataURL(file); });
      await perform(() => api('/cv', { method: 'POST', body: { filename: file.name, base64 } }));
    } catch { setError('The file could not be read. Please choose it again.'); }
    finally { setReading(false); if (fileInput.current) fileInput.current.value = ''; }
  };
  const document = workspace?.document;
  const disabled = busy || running || reading;
  return <section className="card" aria-labelledby="import-title"><header className="card-head"><div><h2 id="import-title" className="card-title">Your CV</h2><p>Karva suggests facts from it. Nothing is final until you confirm it.</p></div></header>
    <div className="card-body">
      {document ? <div className="document"><span className="tile"><FileText /></span><div><strong>{document.filename}</strong><span className="helper">{document.characters.toLocaleString('en-GB')} characters read</span></div><span className="badge approved">Imported</span></div>
        : workspace?.suppliedCvAvailable ? <div className="document"><span className="tile"><FileText /></span><div><strong>CV already on this computer</strong><span className="helper">Word document</span></div><button className="button secondary small" disabled={disabled} onClick={() => { void perform(() => api('/cv/supplied', { method: 'POST' })); }}>Use this CV</button></div> : null}
      <div className={`dropzone ${dragging ? 'dragging' : ''}`} onDragOver={event => { event.preventDefault(); if (!disabled) setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={event => { event.preventDefault(); setDragging(false); if (!disabled) void upload(event.dataTransfer.files[0]); }}>
        {reading ? <LoaderCircle className="spin" /> : <Upload />}<p>{reading ? 'Reading your CV…' : document ? 'Drop a different CV here' : 'Drop your CV here'}</p>
        <button className="button secondary small" disabled={disabled} onClick={() => fileInput.current?.click()}>Choose file</button><span className="caption">Word document (.docx), up to 5 MB</span>
        <input ref={fileInput} type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" aria-label="Upload CV" tabIndex={-1} className="visually-hidden" disabled={disabled} onChange={event => { void upload(event.target.files?.[0]); }} />
      </div>
      <div className="actions"><button className="button primary" disabled={disabled || !document || !workspace?.connection.model} onClick={() => { void perform(() => api('/analysis', { method: 'POST' })).then(started => { if (started) onAnalysisStarted(); }); }}>{running ? <LoaderCircle className="spin" /> : <Sparkles />}{running ? 'Analysing…' : 'Analyse with ChatGPT'}</button>
        {onBack ? <button className="button ghost" onClick={onBack}>Back to profile</button> : null}
        {!workspace?.connection.connected ? <p className="helper"><a href="#/settings">Connect ChatGPT</a> first.</p> : !workspace.connection.model ? <p className="helper"><a href="#/settings">Choose a model</a> first.</p> : !document ? <p className="helper">Add your CV first.</p> : null}</div>
      {document ? <details className="source-details"><summary>Show the text Karva read</summary><pre className="source-text" tabIndex={0}>{document.text}</pre></details> : null}
    </div>
  </section>;
}

function Questions({ controller, draft }: { controller: WorkspaceController; draft: Profile }) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const disabled = controller.busy || controller.running;
  const send = async (question: string, answer: string) => {
    if (await controller.perform(() => api('/profile/answer', { method: 'POST', body: { id: draft.id, revision: draft.revision, question, answer } }))) focusSoon(draft.questions.length > 1 ? 'question-0' : 'facts-title');
  };
  return <section className="card" aria-labelledby="questions-title"><header className="card-head"><div><h2 id="questions-title" className="card-title">Karva has {draft.questions.length === 1 ? 'a question' : `${draft.questions.length} questions`}</h2><p>Optional. Your answers are saved as facts you confirmed yourself.</p></div></header>
    <ul className="rows">{draft.questions.map((question, index) => <li key={question}><form className="question" onSubmit={event => { event.preventDefault(); void send(question, (answers[question] ?? '').trim()); }}>
      <label htmlFor={`question-${index}`}>{question}</label>
      <textarea id={`question-${index}`} rows={2} maxLength={600} value={answers[question] ?? ''} placeholder="Your answer" onChange={event => setAnswers({ ...answers, [question]: event.target.value })} />
      <div className="actions"><button className="button secondary small" disabled={disabled || !answers[question]?.trim()}>Save answer</button><button type="button" className="button ghost small" disabled={disabled} onClick={() => { void send(question, ''); }}>Dismiss</button></div>
    </form></li>)}</ul>
  </section>;
}

function FactBadge({ fact }: { fact: Fact }) {
  if (fact.status === 'excluded') return <span className="badge">Excluded</span>;
  if (fact.status === 'accepted') return <span className="badge approved">Confirmed</span>;
  return isUnsupported(fact) ? <span className="badge warning">Not in CV</span> : <span className="badge draft">To check</span>;
}

function AllFacts({ controller, draft }: { controller: WorkspaceController; draft: Profile }) {
  const [filter, setFilter] = useState('all');
  const [editing, setEditing] = useState<Fact>();
  const disabled = controller.busy || controller.running;
  const update = async (fact: Fact, change: Partial<Pick<Fact, 'value' | 'status'>>) => {
    const saved = await controller.saveProfile({ ...draft, facts: draft.facts.map(item => item.id === fact.id ? { ...item, ...change } : item) });
    if (saved) focusSoon(`fact-${fact.id}`);
    return saved;
  };
  const shown = draft.facts.filter(fact => filter === 'all' || fact.category === filter);
  return <section className="card" aria-labelledby="facts-title"><header className="card-head"><div><h2 id="facts-title" className="card-title" tabIndex={-1}>All facts</h2><p>Change your mind here at any time.</p></div></header>
    <div className="tabs" role="group" aria-label="Filter facts">{[['all', 'All'], ...categories].map(([id, label]) => {
      const count = draft.facts.filter(fact => id === 'all' || fact.category === id).length;
      return count ? <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}<span>{count}</span></button> : null;
    })}</div>
    <ul className="rows">{shown.map(fact => <li key={fact.id} id={`fact-${fact.id}`} tabIndex={-1} className={`fact-item ${fact.status}`}>
      <strong>{fact.label}</strong><span>{factFields(fact, draft.facts).map(field => field.value).join(' · ')}</span><FactBadge fact={fact} />
      <div className="row-actions">{fact.status === 'pending' ? null : <button className="button ghost small" disabled={disabled} onClick={() => { void update(fact, { status: 'pending' }); }} aria-label={`Check ${fact.label} again`}><RotateCcw />Undo</button>}
        <button className="button ghost small" disabled={disabled} onClick={() => { controller.setError(''); setEditing(fact); }} aria-label={`Edit ${fact.label}`}>Edit</button>
        {fact.status === 'accepted' ? null : <button className="icon-button" disabled={disabled} onClick={() => { void update(fact, { status: 'accepted' }); }} title="Confirm" aria-label={`Confirm ${fact.label}`}><Check /></button>}
        {fact.status === 'excluded' ? null : <button className="icon-button" disabled={disabled} onClick={() => { void update(fact, { status: 'excluded' }); }} title="Exclude" aria-label={`Exclude ${fact.label}`}><X /></button>}</div>
    </li>)}</ul>
    {editing ? <EditFact fact={editing} error={controller.error} busy={disabled} onClose={() => setEditing(undefined)} onSave={async value => { if (await update(editing, { value, status: 'accepted' })) setEditing(undefined); }} /> : null}
  </section>;
}

function ProfileReview({ controller, draft, document, onImport }: { controller: WorkspaceController; draft: Profile; document: CvDocument; onImport: () => void }) {
  return <><FactReview controller={controller} draft={draft} document={document}><button className="button ghost end" disabled={controller.busy} onClick={onImport}>Use another CV</button></FactReview>
    {draft.questions.length ? <Questions controller={controller} draft={draft} /> : null}
    <AllFacts controller={controller} draft={draft} /></>;
}

export function ProfilePage({ controller }: { controller: WorkspaceController }) {
  const { running, busy, perform } = controller;
  const workspace = controller.workspace!;
  const { draft, document } = workspace;
  const [importMode, setImportMode] = useState(false);
  const run = workspace.run?.documentId === document?.id ? workspace.run : undefined;
  const analyse = () => { void perform(() => api('/analysis', { method: 'POST' })).then(started => { if (started) setImportMode(false); }); };
  const reviewing = !importMode && !running && document && draft?.documentId === document.id ? { draft, document } : undefined;
  return <div className="page">
    <PageIntro title="Profile">{reviewing ? 'Confirm what’s right, change what isn’t, and leave out what you don’t want used.' : 'Karva builds your profile from your CV.'}</PageIntro>
    {controller.error ? <Notice tone="error">{controller.error}</Notice> : null}
    {reviewing && run?.error ? <Notice tone={run.status === 'failed' ? 'error' : undefined}>{run.error}</Notice> : null}
    <Steps workspace={workspace} current={reviewing ? 'review' : 'import'} />
    {reviewing ? <ProfileReview key={reviewing.draft.id} controller={controller} {...reviewing} onImport={() => setImportMode(true)} />
      : <div className="columns"><ImportCv controller={controller} onAnalysisStarted={() => setImportMode(false)} onBack={draft && draft.documentId === document?.id && !running ? () => setImportMode(false) : undefined} /><AiTrail busy={busy} run={run} onCancel={() => { void perform(() => api('/analysis/cancel', { method: 'POST' })); }} onRetry={analyse} /></div>}
  </div>;
}
