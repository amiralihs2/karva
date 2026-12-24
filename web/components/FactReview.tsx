import { Fragment, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowRight, Check } from 'lucide-react';
import type { CvDocument, Fact, Profile } from '../../src/domain.ts';
import { containsQuote, findEvidence } from '../../src/evidence.ts';
import { factFields, isUnsupported, quoteSegments, setupProgress } from '../../src/facts.ts';
import { api } from '../api.ts';
import type { WorkspaceController } from '../useWorkspace.ts';
import { Dialog, Notice } from './Primitives.tsx';

export const categories = [
  ['identity', 'Basics'], ['experience', 'Experience'], ['education', 'Education'],
  ['skill', 'Skills'], ['language', 'Languages'], ['answer', 'Your answers'],
] as const;
type Category = (typeof categories)[number][0];
export const isReviewed = (fact: Fact) => fact.status !== 'pending';
const escapePattern = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function Highlight({ text, values }: { text: string; values: string[] }) {
  const pattern = [...new Set(values)].sort((a, b) => b.length - a.length).map(value => value.trim().split(/\s+/).map(escapePattern).join('\\s+')).filter(Boolean).join('|');
  if (!pattern) return text;
  return text.split(new RegExp(`(${pattern})`, 'giu')).map((part, index) => index % 2 ? <mark key={index}>{part}</mark> : part);
}

function SourceDialog({ document, fact, page, onClose }: { document: CvDocument; fact: Fact; page?: number; onClose: () => void }) {
  const mark = useRef<HTMLElement>(null);
  const match = findEvidence(document.text, fact.evidence);
  const [showText, setShowText] = useState(!page);
  useEffect(() => {
    if (showText) mark.current?.scrollIntoView({ block: 'center' });
  }, [showText]);
  return <Dialog title={page ? `CV · page ${page}` : 'CV source text'} onClose={onClose}>
    <p className="helper">{document.filename}</p>
    {page ? <button className="link" onClick={() => setShowText(value => !value)}>{showText ? 'Show PDF page' : 'Show highlighted source text'}</button> : null}
    {showText ? <pre className="source-text" tabIndex={0} aria-label="CV source text">{match ? <>{document.text.slice(0, match.start)}<mark ref={mark}>{match.text}</mark>{document.text.slice(match.end)}</> : document.text}</pre>
      : <iframe className="source-page" title={`CV page ${page}`} src={`/api/cv/${document.id}/preview#page=${page}`} />}
  </Dialog>;
}

export function EditFact({ fact, error, onClose, onSave, busy }: { fact: Fact; error?: string; onClose: () => void; onSave: (value: string) => Promise<void>; busy: boolean }) {
  const [value, setValue] = useState(fact.value);
  return <Dialog title={`Edit ${fact.label}`} error={error} onClose={onClose}><form onSubmit={event => { event.preventDefault(); void onSave(value.trim()); }}>
    <div className="field"><label htmlFor="fact-value">Correct value</label><textarea id="fact-value" value={value} onChange={event => setValue(event.target.value)} maxLength={600} rows={4} required /></div>
    <p className="helper">Saving confirms this value as your own.{fact.category === 'answer' ? '' : ' The original CV text stays available.'}</p>
    <div className="actions"><button className="button secondary" type="button" onClick={onClose}>Cancel</button><button className="button primary" disabled={busy || !value.trim()}>Save and confirm</button></div>
  </form></Dialog>;
}

/** The one place facts are reviewed; Home and Profile both show this card. */
export function FactReview({ controller, draft, document, children }: { controller: WorkspaceController; draft: Profile; document: CvDocument; children?: ReactNode }) {
  const [category, setCategory] = useState<Category>(() => draft.facts.find(fact => !isReviewed(fact))?.category ?? 'identity');
  const [skipped, setSkipped] = useState<string[]>([]);
  const [editing, setEditing] = useState<Fact>();
  const [source, setSource] = useState<Fact>();
  const [animateNext, setAnimateNext] = useState(false);
  const card = useRef<HTMLElement>(null);
  const reviewed = draft.facts.filter(isReviewed).length;
  const complete = reviewed === draft.facts.length;
  const fact = draft.facts.find(item => item.category === category && !isReviewed(item) && !skipped.includes(item.id));
  const nextPending = draft.facts.find(item => !isReviewed(item) && !skipped.includes(item.id));
  const skippedHere = draft.facts.some(item => item.category === category && !isReviewed(item));
  const firstSkipped = draft.facts.find(item => item.category !== category && !isReviewed(item));
  const page = fact && controller.workspace?.evidencePages?.[fact.id];
  // An edited confirmation still quotes the user, never the CV.
  const confirmation = !!fact && (fact.origin === 'confirmation' || (fact.evidenceValid && !containsQuote(document.text, fact.evidence)));
  const unsupported = !!fact && isUnsupported(fact);
  const { profileAccepted, tracksReady } = setupProgress(controller.workspace!);
  const quote = fact && !confirmation ? findEvidence(document.text, fact.evidence) : undefined;
  // A quote that occurs twice cannot be located, but it is still in the CV and worth showing.
  const quoteLines = quote ? quoteSegments(quote.text) : fact && !confirmation && fact.evidenceValid ? quoteSegments(fact.evidence) : undefined;
  const fields = fact ? factFields(fact, draft.facts) : [];
  // Mark each supported field inside the quote; a single unstructured value marks its whole quote.
  const sourced = fields.filter(field => !field.confirmed);
  const marked = sourced.length > 1 ? sourced.map(field => field.value) : undefined;
  const quoted = fact ? fact.evidence.replace(/\s+/g, ' ').toLowerCase() : '';
  const inQuote = (value: string) => quoted.includes(value.replace(/\s+/g, ' ').toLowerCase());
  const refocus = useRef(false);
  // The card can take focus only after the edit dialog is gone.
  useEffect(() => { if (!editing && refocus.current) { refocus.current = false; card.current?.focus(); } }, [editing]);
  // A fact that was checked elsewhere is no longer skipped.
  useEffect(() => { setSkipped(ids => { const left = ids.filter(id => draft.facts.some(item => item.id === id && !isReviewed(item))); return left.length === ids.length ? ids : left; }); }, [draft.facts]);
  // Undoing a fact on a finished profile reopens the card at that fact.
  useEffect(() => { if (!complete && nextPending) setCategory(nextPending.category); }, [complete]);
  const disabled = controller.busy || controller.running;
  const update = async (selected: Fact, value: string, keyboard: boolean, status: Fact['status'] = 'accepted') => {
    if (disabled) return;
    setAnimateNext(!keyboard);
    const facts = draft.facts.map(item => item.id === selected.id ? { ...item, status, value } : item);
    if (await controller.saveProfile({ ...draft, facts })) {
      if (!facts.some(item => item.category === category && !isReviewed(item) && !skipped.includes(item.id))) {
        const next = facts.find(item => !isReviewed(item) && !skipped.includes(item.id));
        if (next) setCategory(next.category);
      }
      setEditing(undefined);
    }
    if (keyboard) { refocus.current = !!editing; card.current?.focus(); }
  };
  const openEditor = (selected: Fact) => { controller.setError(''); setEditing(selected); };
  const skip = (selected: Fact, keyboard: boolean) => {
    setAnimateNext(!keyboard);
    const remaining = draft.facts.filter(item => !isReviewed(item) && item.id !== selected.id && !skipped.includes(item.id));
    setSkipped([...skipped, selected.id]);
    if (!remaining.some(item => item.category === category) && remaining[0]) setCategory(remaining[0].category);
    if (keyboard) card.current?.focus();
  };
  const handleKeys = (event: KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget || !fact || disabled || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
    const key = event.key.toLowerCase();
    if (!['enter', 'e', 'x', 'arrowright'].includes(key)) return;
    event.preventDefault();
    if (key === 'enter') void update(fact, fact.value, true);
    if (key === 'x') void update(fact, fact.value, true, 'excluded');
    if (key === 'e') { setAnimateNext(false); openEditor(fact); }
    if (key === 'arrowright') skip(fact, true);
  };

  const accept = () => controller.perform(() => api('/profile/accept', { method: 'POST', body: { id: draft.id, revision: draft.revision } }));
  const tabs = categories.filter(([id]) => draft.facts.some(item => item.category === id));

  return <section className="card" ref={card} tabIndex={complete ? -1 : 0} onKeyDown={handleKeys} aria-labelledby="review-title">
    <header className="card-head">
      <div><h2 id="review-title" className="card-title">{profileAccepted ? 'Profile accepted' : complete ? 'All facts checked' : 'Finish your profile'}</h2>
        <p>{profileAccepted ? 'Only the facts you confirmed can be used in applications.' : complete ? 'Accept this version so Karva can use it for applications.' : 'Check each fact Karva took from your CV.'}</p></div>
      <div className="progress" role="status"><svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="16" /><circle className={reviewed ? '' : 'none'} cx="20" cy="20" r="16" pathLength="1" strokeDasharray="1" strokeDashoffset={1 - reviewed / (draft.facts.length || 1)} /></svg><span><strong>{reviewed}</strong> of {draft.facts.length}<span className="visually-hidden"> facts checked</span></span></div>
    </header>
    {!complete ? <>
      <div className="tabs" role="group" aria-label="Fact categories">
        {tabs.map(([id, label]) => {
          const facts = draft.facts.filter(item => item.category === id);
          return <button key={id} aria-pressed={category === id} onClick={() => { setCategory(id); setAnimateNext(false); }}>{label}<span>{facts.filter(isReviewed).length}/{facts.length}</span></button>;
        })}
      </div>
      {fact ? <>
        <div className={`review-body ${animateNext ? 'fact-arrival' : ''}`} key={fact.id} aria-live="polite">
          <div><span className="caption">Karva understood</span><dl className="fields">{fields.map((field, index) => <Fragment key={`${index}-${field.label}`}><dt>{field.label}</dt>
              <dd>{field.value}{field.confirmed ? <span className="badge approved">Confirmed by you</span>
                : marked && !unsupported && !inQuote(field.value) ? <span className="unquoted">Not in this quote · please check</span> : null}</dd></Fragment>)}</dl>
            {fact.origin === 'user' ? <p className="helper">Edited by you</p> : null}
            {unsupported ? <Notice tone="warning"><strong>Not found in your CV.</strong> Confirm this only if you know it’s true. Otherwise edit or exclude it.</Notice> : null}</div>
          <div><span className="caption">{confirmation ? 'Your own words' : unsupported ? 'Quote Karva gave (not in your CV)' : page ? `From your CV · page ${page}` : 'From your CV'}</span>
            {confirmation || unsupported ? <blockquote className="quote">{fact.evidence}</blockquote>
              : <button type="button" className="quote" onClick={() => setSource(fact)} aria-label={page ? `Open CV at page ${page}` : 'Open this text in your CV'}>
                {quoteLines?.map((line, index) => <span className="quote-line" key={index}>{line.map((segment, part) => <Fragment key={part}>
                  {part ? <span aria-hidden="true"> · </span> : null}
                  {marked ? <Highlight text={segment} values={marked} /> : <mark>{segment}</mark>}</Fragment>)}</span>)}
              </button>}
            {!confirmation ? <button className="link" onClick={() => setSource(fact)}>Open CV{page ? ` · page ${page}` : ''}<ArrowRight /></button> : null}
          </div>
        </div>
        <div className="card-foot actions">
          <button className={`button ${unsupported ? 'secondary' : 'primary'}`} disabled={disabled} onClick={event => { void update(fact, fact.value, event.detail === 0); }}>{unsupported ? 'It’s true, confirm' : 'Confirm'} <kbd>Enter</kbd></button>
          <button className="button secondary" disabled={disabled} onClick={event => { setAnimateNext(event.detail !== 0); openEditor(fact); }}>Edit <kbd>E</kbd></button>
          <button className="button secondary" disabled={disabled} onClick={event => { void update(fact, fact.value, event.detail === 0, 'excluded'); }}>Exclude <kbd>X</kbd></button>
          <button className="button ghost" disabled={disabled} onClick={event => skip(fact, event.detail === 0)}>Skip <kbd>→</kbd></button>
          {children}
        </div>
      </> : <div className="card-foot actions"><p>{skippedHere ? 'You skipped the remaining facts here.' : 'Everything here is checked.'}</p>
        {skippedHere ? <button className="button secondary" onClick={() => { setSkipped(skipped.filter(id => !draft.facts.some(item => item.id === id && item.category === category))); card.current?.focus(); }}>Go back to skipped facts</button> : null}
        {nextPending ?? firstSkipped ? <button className={skippedHere ? 'button ghost' : 'button secondary'} onClick={() => { const next = nextPending ?? firstSkipped!; setSkipped(skipped.filter(id => id !== next.id)); setCategory(next.category); card.current?.focus(); }}>Continue with next fact</button> : null}
        {children}</div>}
    </> : <div className="card-foot actions">
      {profileAccepted ? <a className={`button ${tracksReady ? 'secondary' : 'primary'}`} href="#/tracks">Go to search tracks <ArrowRight /></a>
        : <button className="button primary" disabled={disabled || !draft.facts.some(item => item.status === 'accepted')} onClick={() => { void accept(); }}><Check />Accept profile</button>}
      {!draft.facts.some(item => item.status === 'accepted') ? <p className="helper">Keep at least one fact to accept your profile.</p> : null}
      {children}</div>}
    {editing ? <EditFact fact={editing} error={controller.error} onClose={() => setEditing(undefined)} busy={disabled} onSave={value => update(editing, value, !animateNext)} /> : null}
    {source ? <SourceDialog document={document} fact={source} page={controller.workspace?.evidencePages?.[source.id]} onClose={() => setSource(undefined)} /> : null}
  </section>;
}
