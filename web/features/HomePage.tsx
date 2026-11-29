import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Activity, ArrowRight, Check, ChevronRight, FileText, ListFilter, Sparkles } from 'lucide-react';
import type { CvDocument, Fact, Profile, Workspace } from '../../src/domain.ts';
import { findEvidence } from '../../src/evidence.ts';
import { Dialog, Notice } from '../components/Primitives.tsx';
import type { WorkspaceController } from '../useWorkspace.ts';
import { EditFact } from './ProfilePage.tsx';

const categories = [
  ['identity', 'Basics'], ['experience', 'Experience'], ['education', 'Education'],
  ['skill', 'Skills'], ['language', 'Languages'],
] as const;
type Category = (typeof categories)[number][0];
const isReviewed = (fact: Fact) => fact.status !== 'pending';
const timeFormat = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });

function SourceDialog({ document, fact, page, onClose }: { document: CvDocument; fact: Fact; page?: number; onClose: () => void }) {
  const mark = useRef<HTMLElement>(null);
  const match = findEvidence(document.text, fact.evidence);
  const [showText, setShowText] = useState(!page);
  useEffect(() => {
    if (showText) mark.current?.scrollIntoView({ block: 'center' });
  }, [showText]);
  return <Dialog title={page ? `CV · page ${page}` : 'CV source text'} onClose={onClose}>
    <p className="helper">{document.filename}</p>
    {page ? <button className="home-link" onClick={() => setShowText(value => !value)}>{showText ? 'Show PDF page' : 'Show highlighted source text'}</button> : null}
    {showText ? <pre className="cv-source-text" tabIndex={0} aria-label="CV source text">{match ? <>{document.text.slice(0, match.start)}<mark ref={mark}>{match.text}</mark>{document.text.slice(match.end)}</> : document.text}</pre>
      : <iframe className="cv-page-preview" title={`CV page ${page}`} src={`/api/cv/${document.id}/preview#page=${page}`} />}
  </Dialog>;
}

function FactReview({ controller, draft, document }: { controller: WorkspaceController; draft: Profile; document: CvDocument }) {
  const [category, setCategory] = useState<Category>(() => draft.facts.find(fact => fact.category === 'education' && !isReviewed(fact))?.category ?? draft.facts.find(fact => !isReviewed(fact))?.category ?? 'identity');
  const [skipped, setSkipped] = useState<string[]>([]);
  const [editing, setEditing] = useState<Fact>();
  const [source, setSource] = useState<Fact>();
  const [animateNext, setAnimateNext] = useState(false);
  const card = useRef<HTMLElement>(null);
  const reviewed = draft.facts.filter(isReviewed).length;
  const complete = reviewed === draft.facts.length;
  const fact = draft.facts.find(item => item.category === category && !isReviewed(item) && !skipped.includes(item.id));
  const nextPending = draft.facts.find(item => !isReviewed(item) && !skipped.includes(item.id));
  const page = fact && controller.workspace?.evidencePages?.[fact.id];
  const confirmation = fact?.origin === 'confirmation';
  const quote = fact && !confirmation ? findEvidence(document.text, fact.evidence) : undefined;
  const supportingConfirmation = fact?.category === 'education' && /as explicitly confirmed/i.test(fact.value)
    ? draft.facts.find(item => item.category === 'education' && item.origin === 'confirmation' && item.status === 'accepted')
    : undefined;
  const disabled = controller.busy || controller.running;
  const update = async (selected: Fact, value: string, keyboard: boolean) => {
    if (disabled) return;
    setAnimateNext(!keyboard);
    const facts = draft.facts.map(item => item.id === selected.id ? { ...item, status: 'accepted' as const, value } : item);
    if (await controller.saveProfile({ ...draft, facts })) {
      if (!facts.some(item => item.category === category && !isReviewed(item) && !skipped.includes(item.id))) {
        const next = facts.find(item => !isReviewed(item) && !skipped.includes(item.id));
        if (next) setCategory(next.category);
      }
      setEditing(undefined);
    }
    if (keyboard) card.current?.focus();
  };
  const skip = (selected: Fact, keyboard: boolean) => {
    setAnimateNext(!keyboard);
    const remaining = draft.facts.filter(item => !isReviewed(item) && item.id !== selected.id && !skipped.includes(item.id));
    setSkipped([...skipped, selected.id]);
    if (!remaining.some(item => item.category === category) && remaining[0]) setCategory(remaining[0].category);
  };
  const handleKeys = (event: KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget || !fact || disabled || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
    const key = event.key.toLowerCase();
    if (!['enter', 'e', 'arrowright'].includes(key)) return;
    event.preventDefault();
    if (key === 'enter') void update(fact, fact.value, true);
    if (key === 'e') { setAnimateNext(false); setEditing(fact); }
    if (key === 'arrowright') skip(fact, true);
  };

  return <section className="panel home-review" ref={card} tabIndex={0} onKeyDown={handleKeys} aria-labelledby="review-title">
    <header className="home-card-heading">
      <div><h1 id="review-title" className="home-display">{complete ? 'Profile reviewed' : 'Finish your profile'}</h1>
        <p>{complete ? 'Review your profile and accept it for future applications.' : 'Verify the facts Karva extracted from your CV.'}</p></div>
      <div className="home-progress" role="status"><svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="16" /><circle cx="20" cy="20" r="16" pathLength="1" strokeDasharray="1" strokeDashoffset={1 - reviewed / (draft.facts.length || 1)} /></svg><span><strong>{reviewed} of {draft.facts.length}</strong> reviewed</span></div>
    </header>
    {!complete ? <>
      <div className="home-tabs" role="group" aria-label="Fact categories">
        {categories.map(([id, label]) => {
          const facts = draft.facts.filter(item => item.category === id);
          return <button key={id} className={category === id ? 'selected' : ''} aria-pressed={category === id} onClick={() => { setCategory(id); setAnimateNext(false); }}>{label}<span>{facts.filter(isReviewed).length}/{facts.length}</span></button>;
        })}
      </div>
      {fact ? <>
        <div className={`home-review-body ${animateNext ? 'fact-arrival' : ''}`} key={fact.id} aria-live="polite">
          <div><span className="home-caption">Extracted</span><h2>{fact.label}</h2><p className="home-extracted">{fact.value}</p>
            {fact.origin === 'user' ? <p className="helper">Your correction</p> : null}
            {!quote && !confirmation ? <p className="helper">Karva couldn’t match this quote to the CV. Check the source before confirming.</p> : null}</div>
          <div><span className="home-caption">{confirmation ? 'Your confirmation' : page ? `From your CV · page ${page}` : quote ? 'From your CV' : 'Needs source verification'}</span>
            {confirmation ? <blockquote className="home-quote">{fact.evidence}</blockquote>
              : quote ? <button type="button" className="home-quote quote-link" onClick={() => setSource(fact)} aria-label={page ? `Open CV at page ${page}` : 'Open highlighted CV evidence'}><mark>{quote.text}</mark></button> : null}
            {supportingConfirmation ? <p className="helper">Your confirmation · <q>{supportingConfirmation.evidence}</q></p> : null}
            {!confirmation ? <button className="home-link" onClick={() => setSource(fact)}>Open CV{page ? ` · p. ${page}` : ''}<ArrowRight /></button> : null}
          </div>
        </div>
        <div className="home-review-actions">
          <button className="button primary" disabled={disabled} onClick={event => { void update(fact, fact.value, event.detail === 0); }}>Confirm <kbd>Enter</kbd></button>
          <button className="button secondary" disabled={disabled} onClick={event => { setAnimateNext(event.detail !== 0); setEditing(fact); }}>Edit <kbd>E</kbd></button>
          <button className="button home-ghost" disabled={disabled} onClick={event => skip(fact, event.detail === 0)}>Skip <kbd>→</kbd></button>
          <a className="home-link review-all" href="#/profile">Review all <ArrowRight /></a>
        </div>
      </> : <div className="home-review-idle"><p>{nextPending ? 'You’re caught up in this category.' : 'The remaining facts were skipped for now.'}</p>
        {nextPending ? <button className="button secondary" onClick={() => setCategory(nextPending.category)}>Continue with next fact</button> : <button className="button secondary" onClick={() => { setSkipped([]); const first = draft.facts.find(item => !isReviewed(item)); if (first) setCategory(first.category); }}>Revisit skipped facts</button>}
        <a className="home-link" href="#/profile">Review all <ArrowRight /></a></div>}
    </> : <div className="home-review-idle"><a className="button primary" href="#/profile">Open reviewed profile <ArrowRight /></a></div>}
    {editing ? <EditFact fact={editing} onClose={() => setEditing(undefined)} busy={disabled} onSave={value => update(editing, value, !animateNext)} /> : null}
    {source ? <SourceDialog document={document} fact={source} page={controller.workspace?.evidencePages?.[source.id]} onClose={() => setSource(undefined)} /> : null}
  </section>;
}

function SearchTracks({ controller, draft }: { controller: WorkspaceController; draft?: Profile }) {
  const tracks = draft?.tracks ?? [];
  const drafts = tracks.filter(track => track.enabled && !track.approved);
  const approve = (id?: string) => {
    if (!draft) return;
    void controller.saveProfile({ ...draft, tracks: tracks.map(track => track.enabled && (!id || track.id === id) ? { ...track, approved: true } : track) });
  };
  return <section className="panel home-tracks" aria-labelledby="home-tracks-title">
    <header className="home-subheading">
      <h2 id="home-tracks-title"><ListFilter />Search tracks</h2>
      {draft ? <div><a className="home-link" href="#/tracks">Edit</a>{drafts.length ? <button className="button secondary" onClick={() => approve()} disabled={controller.busy || controller.running}>Approve all</button> : null}</div> : null}
    </header>
    {tracks.length ? <ul className="home-track-list">{tracks.map(track => <li key={track.id}>
      <div><strong>{track.title}</strong><p>{track.employmentTypes.join(' · ')}<span aria-hidden="true"> / </span>{track.locations.join(', ')}</p></div>
      <span className={`home-status ${track.enabled ? (track.approved ? 'approved' : 'draft') : ''}`}>{track.enabled ? (track.approved ? 'Approved' : 'Draft') : 'Paused'}</span>
      {track.enabled && !track.approved ? <button className="icon-button" title="Approve track" aria-label={`Approve ${track.title}`} disabled={controller.busy || controller.running} onClick={() => approve(track.id)}><Check /></button> : null}
    </li>)}</ul> : <p className="home-empty-copy">{draft ? 'No search tracks yet. Add one to shape your search.' : 'Search tracks appear after Karva analyzes your CV.'}</p>}
    {draft ? <footer className="home-section-foot"><a className="home-link" href="#/tracks">{drafts.length ? 'Review draft tracks' : 'Open search tracks'} <ChevronRight /></a></footer> : null}
  </section>;
}

function RecentActivity({ workspace }: { workspace: Workspace }) {
  const { document, run, draft } = workspace;
  const activeRun = run && run.documentId === document?.id ? run : undefined;
  const ready = activeRun?.status === 'completed' ? activeRun.events.at(-1) : undefined;
  const events = document ? [{ at: document.createdAt, message: 'CV imported', icon: FileText }] : [];
  if (draft && draft.documentId === document?.id) events.push({ at: ready?.at ?? draft.createdAt, message: 'Profile and tracks drafted', icon: Sparkles });
  if (activeRun && activeRun.status !== 'completed') {
    const latest = activeRun.events.at(-1);
    if (latest) events.push({ ...latest, icon: Activity });
  }
  return <section className="panel home-activity" aria-labelledby="home-activity-title">
    <header className="home-subheading"><h2 id="home-activity-title"><Activity />AI activity</h2></header>
    {events.length ? <ol>{events.map(({ at, message, icon: Icon }) => <li key={`${at}-${message}`}><span className="home-event-icon"><Icon /></span><span>{message}</span><time dateTime={at}>{timeFormat.format(new Date(at))}</time></li>)}</ol>
      : <p className="home-empty-copy">Nothing yet. Activity appears when Karva works for you.</p>}
  </section>;
}

export function HomePage({ controller }: { controller: WorkspaceController }) {
  const workspace = controller.workspace!;
  const { draft, document } = workspace;
  const currentDraft = document && draft?.documentId === document.id ? draft : undefined;
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
  return <div className="home">
    <p className="home-intro">{hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'}</p>
    {controller.error ? <Notice error>{controller.error}</Notice> : null}
    {currentDraft && document ? <FactReview key={currentDraft.id} controller={controller} draft={currentDraft} document={document} /> :
      <section className="panel home-start"><h1 className="home-display">{document ? 'Build your profile' : 'Start with your CV'}</h1>
        <p>{controller.running ? 'Karva is reading your experience and checking the evidence.' : document ? 'Use ChatGPT to turn your CV into a profile and draft search tracks.' : 'Import your CV so Karva can suggest facts and search tracks for you to review.'}</p>
        <a className="button primary" href="#/profile">{controller.running ? 'View analysis' : document ? 'Open CV setup' : 'Go to CV import'} <ArrowRight /></a>
      </section>}
    <div className="home-columns"><SearchTracks controller={controller} draft={currentDraft} /><RecentActivity workspace={workspace} /></div>
  </div>;
}
