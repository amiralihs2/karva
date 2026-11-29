import { useRef, useState } from 'react';
import { FileText, Upload, Sparkles, LoaderCircle, ArrowRight, Search, NotebookPen, Check, X, Pencil, ChevronRight } from 'lucide-react';
import type { Fact, Profile } from '../../src/domain.ts';
import type { WorkspaceController } from '../useWorkspace.ts';
import { api } from '../api.ts';
import { cleanValue, factFields, trackNames } from '../../src/facts.ts';
import { AiTrail } from '../components/AiTrail.tsx';
import { Dialog, Notice, Steps } from '../components/Primitives.tsx';

function NextSteps() {
  return <section className="next-steps"><h2>What happens next</h2><div className="next-grid">{[
    { icon: FileText, title: 'A profile you control', description: 'Review and edit your AI profile. Decide what to keep and what to change.' },
    { icon: Search, title: 'Searches shaped around you', description: 'Build search tracks around your skills, experience and preferences.' },
    { icon: NotebookPen, title: 'Letters in your voice', description: 'Your sample guides the style. Your verified profile supplies the facts.' },
  ].map(({ icon: Icon, title, description }) => <div key={title}><Icon /><div><h3>{title}</h3><p>{description}</p></div></div>)}</div></section>;
}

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
  return <section className="panel import-panel"><h2>Start with your CV</h2><p className="section-description">AI will map your experience, show its evidence and suggest where to look.</p>
    {document ? <div className="document-source selected"><FileText /><div><strong>{document.filename}</strong><span>DOCX · {document.characters.toLocaleString('en-GB')} characters read</span></div><span className="ready-label"><Check />Ready</span></div>
      : workspace?.suppliedCvAvailable ? <div className="document-source"><FileText /><div><strong>Your supplied CV</strong><span>DOCX · original layout preserved</span></div><button className="button secondary" disabled={disabled} onClick={() => { void perform(() => api('/cv/supplied', { method: 'POST' })); }}>Use this CV</button></div> : null}
    <div className={`dropzone ${dragging ? 'dragging' : ''} ${disabled ? 'disabled' : ''}`} onDragOver={event => { event.preventDefault(); if (!disabled) setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={event => { event.preventDefault(); setDragging(false); if (!disabled) void upload(event.dataTransfer.files[0]); }}>
      {reading ? <LoaderCircle className="spin upload-icon" /> : <Upload className="upload-icon" />}<p>{reading ? 'Reading your CV…' : <>Drop a CV here, or <button className="inline-link" disabled={disabled} onClick={() => fileInput.current?.click()}>browse files</button></>}</p><span>DOCX · up to 5 MB</span><input ref={fileInput} type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" aria-label="Upload CV" className="visually-hidden" disabled={disabled} onChange={event => { void upload(event.target.files?.[0]); }} />
    </div>
    <button className="button primary analyze-button" disabled={disabled || !document || !workspace?.connection.model} onClick={() => { void perform(() => api('/analysis', { method: 'POST' })).then(started => { if (started) onAnalysisStarted(); }); }}>{running ? <LoaderCircle className="spin" /> : <Sparkles />}{running ? 'Analyzing your experience…' : 'Analyze with AI'}</button>
    {!workspace?.connection.connected ? <p className="helper"><a href="#/settings">Connect ChatGPT</a> to analyze your CV.</p> : !workspace.connection.model ? <p className="helper"><a href="#/settings">Choose an available model</a> to start analysis.</p> : !document ? <p className="helper">Choose a CV to start analysis.</p> : <p className="helper">Your profile is a draft until you approve it.</p>}
    {onBack ? <button className="text-button" onClick={onBack}>Return to profile</button> : null}
    {document ? <details className="source-preview"><summary>View extracted CV text</summary><pre>{document.text}</pre></details> : null}
  </section>;
}

export function EditFact({ fact, onClose, onSave, busy }: { fact: Fact; onClose: () => void; onSave: (value: string) => Promise<void>; busy: boolean }) {
  const [value, setValue] = useState(fact.value);
  return <Dialog title={`Edit ${fact.label}`} onClose={onClose}><form onSubmit={event => { event.preventDefault(); void onSave(value.trim()); }}><label className="field-label" htmlFor="fact-value">Correct value</label><textarea id="fact-value" value={value} onChange={event => setValue(event.target.value)} maxLength={600} rows={4} autoFocus required /><p className="helper">Saving confirms this value as your correction. The original CV evidence stays available.</p><div className="button-row"><button className="button secondary" type="button" onClick={onClose}>Cancel</button><button className="button primary" disabled={busy || !value.trim()}>Save and confirm</button></div></form></Dialog>;
}

function ProfileReview({ controller, onImport }: { controller: WorkspaceController; onImport: () => void }) {
  const { workspace, busy, saveProfile, perform } = controller;
  const draft = workspace!.draft!;
  const [selectedId, setSelectedId] = useState(draft.facts[0]?.id);
  const [editing, setEditing] = useState<Fact>();
  const [filter, setFilter] = useState('all');
  const selected = draft.facts.find(fact => fact.id === selectedId) ?? draft.facts[0];
  const reviewed = draft.facts.filter(fact => fact.status !== 'pending').length;
  const pending = draft.facts.length - reviewed;
  const accepted = workspace?.accepted?.id === draft.id && workspace.accepted.revision === draft.revision;
  const updateFact = async (id: string, change: Partial<Pick<Fact, 'value' | 'status'>>) => saveProfile({ ...draft, facts: draft.facts.map(fact => fact.id === id ? { ...fact, ...change } : fact) });
  const filtered = draft.facts.filter(fact => filter === 'all' || (filter === 'skills' ? ['skill', 'language'].includes(fact.category) : fact.category === filter));
  return <div className="profile-grid review-grid"><section className="panel review-panel" aria-labelledby="extracted-title"><div className="section-heading"><div><h2 id="extracted-title">Extracted from your CV</h2><p className="section-description">{accepted ? 'Accepted profile' : 'Draft · needs your review'}</p></div><span className="review-count">{reviewed} of {draft.facts.length} reviewed</span></div>
    <div className="filter-tabs" role="group" aria-label="Filter profile facts">{[['all', 'All facts'], ['education', 'Education'], ['experience', 'Experience'], ['skills', 'Skills & languages']].map(([id, label]) => <button key={id} aria-pressed={filter === id} className={filter === id ? 'selected' : ''} onClick={() => setFilter(id)}>{label}</button>)}</div>
    <div className="fact-list">{filtered.length ? filtered.map(fact => <article key={fact.id} className={`fact-row ${selected?.id === fact.id ? 'is-selected' : ''} ${fact.status === 'excluded' ? 'excluded' : ''}`}>
      <button className="fact-content" onClick={() => setSelectedId(fact.id)} aria-label={`View evidence for ${fact.label}`} aria-pressed={selected?.id === fact.id}><span className="fact-heading"><strong>{fact.label}</strong><span>{factFields(fact, draft.facts).map(field => field.value).join(' · ')}</span></span><span className="evidence-label">{fact.origin === 'confirmation' ? 'Your confirmation' : fact.origin === 'user' ? 'Your correction · original CV evidence' : fact.evidenceValid ? 'CV evidence' : 'Quote not found · confirm manually'}</span><q>{fact.evidence}</q></button>
      <div className="fact-actions"><button className="text-button" disabled={busy} onClick={() => setEditing(fact)} aria-label={`Edit ${fact.label}`}><Pencil /><span>Edit</span></button><button className={`review-toggle ${fact.status === 'accepted' ? 'kept' : ''}`} disabled={busy} onClick={() => { void updateFact(fact.id, { status: fact.status === 'accepted' ? 'pending' : 'accepted' }); }} aria-label={fact.status === 'accepted' ? `Unconfirm ${fact.label}` : `Confirm ${fact.label}`} title={fact.status === 'accepted' ? 'Confirmed by you' : 'Confirm this fact'} aria-pressed={fact.status === 'accepted'}><Check /></button><button className={`icon-button exclude ${fact.status === 'excluded' ? 'is-excluded' : ''}`} disabled={busy} onClick={() => { void updateFact(fact.id, { status: fact.status === 'excluded' ? 'pending' : 'excluded' }); }} aria-label={fact.status === 'excluded' ? `Restore ${fact.label}` : `Exclude ${fact.label}`} title={fact.status === 'excluded' ? 'Restore fact' : 'Exclude fact'}><X /></button></div>
    </article>) : <p className="empty-row">No facts in this category. Check the other sections.</p>}</div>
    <div className="review-footer">{draft.questions.length ? <div className="review-notes"><h3>Review notes</h3><ul>{draft.questions.map(question => <li key={question}>{question}</li>)}</ul></div> : null}
      {accepted ? <Notice>Your reviewed profile is saved. Your search directions are ready to shape.</Notice> : <p className="helper">{pending ? `Confirm or exclude the remaining ${pending} ${pending === 1 ? 'fact' : 'facts'} to accept your profile.` : 'All facts reviewed. Accept this version when you’re ready.'}</p>}
      <div className="button-row"><button className="button primary" disabled={busy || pending > 0 || accepted || !draft.facts.some(fact => fact.status === 'accepted')} onClick={() => { void perform(() => api('/profile/accept', { method: 'POST', body: { id: draft.id, revision: draft.revision } })); }}><Check />{accepted ? 'Profile accepted' : 'Accept reviewed profile'}</button><button className="button secondary" disabled={busy} onClick={onImport}>Import another CV</button>{accepted ? <a className="button secondary" href="#/tracks">Shape your search<ArrowRight /></a> : null}</div>
    </div>
    {editing ? <EditFact fact={editing} busy={busy} onClose={() => setEditing(undefined)} onSave={async value => { if (await updateFact(editing.id, { value, status: 'accepted' })) setEditing(undefined); }} /> : null}
  </section>
  <aside className="review-evidence"><section className="panel evidence-panel"><h2>Why this is here</h2>{selected ? <><h3>{selected.origin === 'confirmation' ? 'Your confirmation' : `CV · ${selected.label}`}</h3><div className="quote-box" key={selected.id}><FileText /><blockquote>{selected.evidence}</blockquote></div><p>{selected.origin === 'confirmation' ? 'You supplied this correction directly. It takes precedence over conflicting CV wording.' : selected.evidenceValid ? 'This quote appears in your CV. Check that the extracted fact describes it accurately.' : 'This quote could not be matched to your CV. Check the source text or edit the fact before confirming it.'}</p>{cleanValue(selected.value) !== cleanValue(selected.originalValue) ? <p className="helper">Original extraction: {cleanValue(selected.originalValue)}</p> : null}</> : <p>No fact selected.</p>}
    <div className="suggestions"><h2>Suggested search directions</h2>{draft.tracks.slice(0, 3).map(track => <div className="track-summary" key={track.id}><Search /><div><h3>{trackNames(track).name}</h3><span className="subtle-label">AI suggestion</span><p>{track.reason}</p></div></div>)}<a className="text-link" href="#/tracks">Review search tracks<ChevronRight /></a></div><p className="helper">{accepted ? 'Only your confirmed facts can support future applications.' : 'Nothing is used for applications until you accept your profile.'}</p>
  </section></aside></div>;
}

export function ProfilePage({ controller }: { controller: WorkspaceController }) {
  const { workspace, running, busy, perform } = controller;
  const [importMode, setImportMode] = useState(false);
  const reviewing = !!workspace?.draft && !importMode && !running && workspace.draft.documentId === workspace.document?.id;
  return <>
    <header className="page-heading"><h1>{reviewing ? 'Review your AI profile' : 'My profile'}</h1><p>{reviewing ? 'Check the facts. Keep what fits. Change what doesn’t.' : 'Turn your experience into a search plan.'}</p></header>
    {controller.error ? <Notice error>{controller.error}</Notice> : null}
    {reviewing && workspace?.run?.documentId === workspace?.document?.id && workspace?.run?.error ? <Notice error={workspace.run.status === 'failed'}>{workspace.run.error}</Notice> : null}
    <Steps current={reviewing ? 1 : 0} />
    {reviewing ? <ProfileReview key={workspace!.draft!.id} controller={controller} onImport={() => setImportMode(true)} /> : <><div className="profile-grid"><ImportCv controller={controller} onAnalysisStarted={() => setImportMode(false)} onBack={workspace?.draft && !running ? () => setImportMode(false) : undefined} /><AiTrail busy={busy} run={workspace?.run?.documentId === workspace?.document?.id ? workspace?.run : undefined} onCancel={() => { void perform(() => api('/analysis/cancel', { method: 'POST' })); }} onRetry={() => { void perform(() => api('/analysis', { method: 'POST' })).then(started => { if (started) setImportMode(false); }); }} /></div><NextSteps /></>}
  </>;
}
