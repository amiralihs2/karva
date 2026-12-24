import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Download, LoaderCircle, PenLine, Undo2 } from 'lucide-react';
import type { Draft, DraftIssue, JobDetail, JobsSnapshot, Language, PromptKind } from '../../src/jobs/types.ts';
import { api, saveFile } from '../api.ts';
import { counted, hasApplied, placeIssues, textCheck } from '../jobs.ts';
import { useEdit, type JobsController } from '../useJobs.ts';
import { useUnsaved } from '../unsaved.ts';
import { Dialog, focusSoon, Notice } from './Primitives.tsx';

const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });

function WriteForm({ detail, snapshot, jobs, first, unsaved, onStarted }: { detail: JobDetail; snapshot: JobsSnapshot; jobs: JobsController; first: boolean; unsaved: boolean; onStarted: () => void }) {
  const { job } = detail, name = `write:${job.id}`;
  const posting = job.match?.postingLanguage;
  const [language, setLanguage] = useState<Language>();
  const [chosen, setChosen] = useState<Partial<Record<PromptKind, string>>>({});
  const prompt = (kind: PromptKind) => snapshot.prompts.find(item => item.id === chosen[kind] && item.kind === kind) ?? snapshot.prompts.find(item => item.kind === kind && item.isDefault) ?? snapshot.prompts.find(item => item.kind === kind);
  const picked = language ?? detail.draft?.language ?? (posting === 'German' ? 'German' : 'English');
  const write = () => { void jobs.act(name, () => api(`/jobs/${job.id}/draft`, { method: 'POST', body: { cvPromptId: prompt('cv')?.id, letterPromptId: prompt('letter')?.id, language: picked } })).then(started => { if (started) { onStarted(); focusSoon('documents-title'); } }); };
  return <div className="stack">
    <div className="picker">{(['cv', 'letter'] as const).map(kind => <div className="field" key={kind}><label htmlFor={`prompt-${kind}`}>{kind === 'cv' ? 'CV prompt' : 'Letter prompt'}</label><div className="select"><select id={`prompt-${kind}`} value={prompt(kind)?.id ?? ''} onChange={event => setChosen({ ...chosen, [kind]: event.target.value })}>
      {snapshot.prompts.filter(item => item.kind === kind).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select><ChevronDown /></div></div>)}
      <div className="field"><label htmlFor="draft-language">Language</label><div className="select"><select id="draft-language" value={picked} onChange={event => setLanguage(event.target.value as Language)}>{(['English', 'German'] as const).map(item => <option key={item}>{item}</option>)}</select><ChevronDown /></div></div></div>
    {jobs.error(name) ? <Notice tone="error">{jobs.error(name)}</Notice> : null}
    {unsaved ? <p className="helper">Save your changes first.</p> : null}
    {detail.draft && !detail.draft.approvedAt ? <p className="helper">Want to keep the current version? Approve it first. Older versions can’t be approved later.</p> : null}
    <div className="actions"><button className={`button ${first ? 'primary' : 'secondary'}`} disabled={jobs.busy(name) || unsaved || !!snapshot.working[job.id]} onClick={write}><PenLine />{first ? 'Write CV and letter' : 'Write a new version'}</button><a className="link" href="#/writing">Edit prompts</a></div>
  </div>;
}

const Issues = ({ issues, changed }: { issues: DraftIssue[]; changed: boolean }) => <>{issues.map((issue, index) => <div className="issue" key={index}><p><strong>Please check:</strong> {issue.problem}</p>{issue.quote ? <p>“{issue.quote}”</p> : null}{changed ? <p>You changed this text. Karva checks it again when you save.</p> : null}</div>)}</>;

const toForm = (draft: Draft) => ({
  cv: Object.fromEntries(draft.cvEdits.map(edit => [edit.paragraph, { text: edit.text, keep: false }])),
  subject: draft.letter.subject, greeting: draft.letter.greeting, paragraphs: draft.letter.paragraphs.map(({ text }) => text), closing: draft.letter.closing,
});

/** Only for approved drafts. Word makes the PDF, which takes a moment, so the page waits for it instead of leaving the user in doubt. */
function Downloads({ draft, pdfReady, onMade }: { draft: Draft; pdfReady: boolean; onMade: () => Promise<void> }) {
  const [making, setMaking] = useState<PromptKind>();
  const [error, setError] = useState('');
  const save = async (kind: PromptKind) => {
    if (making) return;
    setMaking(kind); setError('');
    try { await saveFile(`/drafts/${draft.id}/${kind}.pdf`, `${kind === 'cv' ? 'CV' : 'Cover letter'}.pdf`); void onMade(); }
    catch (failure) { setError((failure as Error).message); }
    finally { setMaking(undefined); }
  };
  const word = (kind: PromptKind, label: string, tone: string) => <a className={`button ${tone}`} href={`/api/drafts/${draft.id}/${kind}.docx`} download><Download />{label}</a>;
  return <>{pdfReady ? (['cv', 'letter'] as const).map(kind => <button key={kind} className={`button ${kind === 'cv' ? 'primary' : 'secondary'}`} aria-busy={making === kind} disabled={!!making && making !== kind} onClick={() => { void save(kind); }}>{making === kind ? <LoaderCircle className="spin" /> : <Download />}Download {kind === 'cv' ? 'CV' : 'letter'} (PDF)</button>) : null}
    {pdfReady ? <span className="actions">{word('cv', 'CV (Word)', 'ghost small')}{word('letter', 'Letter (Word)', 'ghost small')}</span> : <>{word('cv', 'Download CV (Word)', 'secondary')}{word('letter', 'Download letter (Word)', 'secondary')}</>}
    <p className={making ? 'helper full' : 'visually-hidden'} role="status">{making ? 'Word is making your PDF. This can take a moment.' : ''}</p>
    {error ? <div className="full"><Notice tone="error">{error}</Notice></div> : null}
    {pdfReady ? null : <p className="helper full">For a PDF, open the file, choose Print and save it as PDF. Look through it once, because the layout can change without Microsoft Word.</p>}</>;
}

/** `lock` says why the text cannot be changed right now. */
function Editor({ draft, jobs, lock, stale, pdfReady, onSaved, onApprove, onDirty }: { draft: Draft; jobs: JobsController; lock: string; stale: boolean; pdfReady: boolean; onSaved: () => Promise<void>; onApprove: (draft: Draft, stale: boolean) => void; onDirty: (dirty: boolean) => void }) {
  const [tab, setTab] = useState<'letter' | 'cv'>('letter');
  const [problem, setProblem] = useState('');
  const [saving, setSaving] = useState(false);
  const saved = toForm(draft), form = useEdit(saved), { value, dirty } = form;
  // Edits belong to the revision they were made on. If another window saved first, the server refuses instead of losing that work.
  const revision = useRef(draft.revision);
  if (!dirty) revision.current = draft.revision;
  useUnsaved(dirty);
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  const lang = draft.language === 'German' ? 'de' : 'en', name = `draft:${draft.jobId}`, busy = jobs.busy(name) || saving, locked = !!lock || busy;
  const places = [...draft.cvEdits.map(edit => `cv:${edit.paragraph}`), ...draft.letter.paragraphs.map((_, index) => `letter:${index}`), 'letter:subject', 'letter:greeting', 'letter:closing'];
  const issues = placeIssues(draft.issues, places);
  const letterIssues = draft.issues.filter(issue => issue.where.startsWith('letter')).length, cvIssues = draft.issues.filter(issue => issue.where.startsWith('cv')).length;
  const set = (patch: Partial<typeof value>) => { setProblem(''); form.set({ ...value, ...patch }); };
  const setCv = (paragraph: number, patch: Partial<(typeof value.cv)[string]>) => set({ cv: { ...value.cv, [paragraph]: { ...value.cv[paragraph], ...patch } } });
  const save = async () => {
    const paragraphs = value.paragraphs.map(text => text.trim()).filter(Boolean);
    if (!value.subject.trim() || !value.greeting.trim() || !value.closing.trim() || !paragraphs.length) { setProblem('The letter needs a subject, a greeting, some text and a closing.'); setTab('letter'); return; }
    if (draft.cvEdits.some(edit => edit.action === 'rewrite' && !value.cv[edit.paragraph].keep && !value.cv[edit.paragraph].text.trim())) { setProblem('One CV change is empty. Write something or keep the original.'); setTab('cv'); return; }
    // The text stays locked until the page shows the saved version, so nothing typed in between can get lost.
    setSaving(true);
    const result = await jobs.act(name, () => api<Draft>(`/drafts/${draft.id}`, { method: 'PATCH', body: { revision: revision.current,
      cvEdits: draft.cvEdits.map(({ paragraph, action }) => { const { keep, text } = value.cv[paragraph]; return { paragraph, action: keep ? 'keep' : action, text: keep || action === 'remove' ? '' : text.trim() }; }),
      letter: { subject: value.subject.trim(), greeting: value.greeting.trim(), paragraphs, closing: value.closing.trim() } } }));
    if (result) { await onSaved(); form.reset(); }
    setSaving(false);
    return result;
  };
  const approve = async () => { const current = dirty ? await save() : draft; if (current) onApprove(current, stale && !dirty); };
  const field = (place: string, label: string, text: string, before: string, change: (text: string) => void, options?: { long?: boolean; help?: string }) => { const found = issues.at(place), id = `draft-${place.replace(':', '-')}`;
    return <div className={`field ${found.length ? 'has-issue' : ''}`} key={place}><label htmlFor={id}>{label}</label>
      {options?.long ? <textarea id={id} lang={lang} className="grow" rows={Math.max(2, Math.ceil(text.length / 80))} value={text} maxLength={1400} readOnly={locked} aria-describedby={found.length ? `${id}-issues` : undefined} onChange={event => change(event.target.value)} />
        : <input id={id} lang={lang} value={text} maxLength={place === 'letter:subject' ? 160 : 120} readOnly={locked} aria-describedby={found.length ? `${id}-issues` : undefined} onChange={event => change(event.target.value)} />}
      {found.length ? <div id={`${id}-issues`}><Issues issues={found} changed={text !== before} /></div> : null}</div>; };
  return <>
    <div className="tabs" role="group" aria-label="Documents">{([['letter', 'Cover letter', letterIssues], ['cv', 'CV changes', cvIssues]] as const).map(([id, label, count]) => <button key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>{label}<span>{count ? `${count} to check` : id === 'cv' ? draft.cvEdits.length : ''}</span></button>)}</div>
    <div className="card-body stack editor">
      {stale && !draft.submittedAt ? <Notice tone="warning"><strong>Your profile changed after this was written.</strong> {draft.approvedAt ? 'This approved version stays as it is. Read it again before you send it, or write a new version.' : 'Karva checked the text against your profile again. Read every sentence before you approve.'}</Notice> : null}
      {draft.uncheckedByAi ? <Notice tone="warning">The second check didn’t finish. Read every sentence yourself before you approve.{draft.uncheckedReason ? ` ${draft.uncheckedReason}` : ''}</Notice> : null}
      {issues.elsewhere.length ? <Issues issues={issues.elsewhere} changed={false} /> : null}
      {tab === 'letter' ? <>
        {field('letter:subject', 'Subject', value.subject, saved.subject, subject => set({ subject }))}
        {field('letter:greeting', 'Greeting', value.greeting, saved.greeting, greeting => set({ greeting }))}
        {value.paragraphs.map((text, index) => field(`letter:${index}`, `Paragraph ${index + 1}`, text, saved.paragraphs[index] ?? '', next => set({ paragraphs: value.paragraphs.map((item, position) => position === index ? next : item) }), { long: true }))}
        {field('letter:closing', 'Closing', value.closing, saved.closing, closing => set({ closing }))}
        {lock ? null : <p className="helper">Empty a paragraph to remove it.</p>}
      </> : draft.cvEdits.length ? <ol className="cv-edits">{draft.cvEdits.map(edit => { const item = value.cv[edit.paragraph] ?? saved.cv[edit.paragraph], place = `cv:${edit.paragraph}`, found = issues.at(place), id = `cv-edit-${edit.paragraph}`;
        return <li key={edit.paragraph} className={found.length && !item.keep ? 'has-issue' : ''}><div className="before-after"><div><span className="caption">Your CV now</span><p lang={lang}>{edit.original}</p></div>
          <div><label className="caption" htmlFor={id}>{item.keep ? 'Stays as it is' : edit.action === 'remove' ? 'Removed from this CV' : 'New text'}</label>
            {item.keep ? <p lang={lang}>{edit.original}</p> : edit.action === 'remove' ? <p><s lang={lang}>{edit.original}</s></p>
              : <textarea id={id} lang={lang} className="grow" rows={Math.max(2, Math.ceil(item.text.length / 45))} value={item.text} maxLength={900} readOnly={locked} aria-describedby={found.length ? `${id}-issues` : undefined} onChange={event => setCv(edit.paragraph, { text: event.target.value })} />}</div></div>
          {found.length && !item.keep ? <div id={`${id}-issues`}><Issues issues={found} changed={item.text !== edit.text} /></div> : null}
          <div className="actions">{edit.reason ? <p className="helper">{edit.reason}</p> : null}{lock ? null : <button type="button" className="button ghost small end" disabled={busy} onClick={() => setCv(edit.paragraph, { keep: !item.keep })}>{item.keep ? <PenLine /> : <Undo2 />}{item.keep ? 'Use the change' : 'Keep original'}</button>}</div></li>; })}</ol>
        : <p className="helper">No changes. Your CV fits this job as it is.</p>}
      {draft.missing.length ? <Notice><strong>Karva couldn’t find this in your profile:</strong><ul className="changes">{draft.missing.map((question, index) => <li key={index}>{question}</li>)}</ul><p>If you have a true answer, add it to the text yourself.</p></Notice> : null}
      {dirty && draft.approvedAt ? <p className="helper">{draft.submittedAt ? 'The version you sent' : 'Your approved version'} stays as it is. Karva saves these changes as a new version, which you approve again.</p> : null}
      {problem || jobs.error(name) ? <Notice tone="error">{problem || jobs.error(name)}</Notice> : null}
    </div>
    <div className="card-foot actions">
      {draft.approvedAt && !dirty ? <><span className="state" id="draft-state" tabIndex={-1}><Check />Approved</span>
        <Downloads draft={draft} pdfReady={pdfReady} onMade={onSaved} /></>
        : lock ? <p className="helper">{lock}</p>
          : <><button className="button primary" disabled={busy} onClick={() => { void approve(); }}>{busy ? <LoaderCircle className="spin" /> : <Check />}{dirty ? 'Save and approve' : 'Approve'}</button>
            <button className="button secondary" disabled={busy || !dirty} onClick={() => { void save(); }}>Save</button>{dirty ? <button className="button ghost" disabled={busy} onClick={() => { setProblem(''); form.reset(); }}>Undo my changes</button> : <p className="helper">{textCheck} Then you can download the {pdfReady ? 'PDF' : 'Word'} files.</p>}</>}
    </div>
  </>;
}

export function Documents({ detail, snapshot, jobs, reload }: { detail: JobDetail; snapshot: JobsSnapshot; jobs: JobsController; reload: () => Promise<void> }) {
  const { job, draft: latest, draftVersions } = detail;
  const writing = snapshot.working[job.id] === 'writing';
  const [older, setOlder] = useState<Draft>();
  const [dirty, setDirty] = useState(false);
  // Set while a request from this page runs, so a run that ends without a new draft can be explained.
  const [asked, setAsked] = useState<{ before?: string; ended: boolean }>();
  const wasWriting = useRef(false);
  useEffect(() => {
    if (wasWriting.current && !writing) void reload().then(() => setAsked(previous => previous && { ...previous, ended: true }));
    wasWriting.current = writing;
  }, [writing, reload]);
  const [confirming, setConfirming] = useState<{ draft: Draft; stale: boolean }>();
  const failed = asked?.ended && asked.before === latest?.id;
  const draft = older ?? latest, viewingOlder = !!older && older.id !== latest?.id;
  const saving = `draft:${job.id}`;
  // The server refuses when the profile changed in the meantime. The page then shows the new warnings, and the user decides again.
  const approve = async (selected: Draft, confirm = false) => {
    const done = await jobs.act(saving, () => api<Draft>(`/drafts/${selected.id}/approve`, { method: 'POST', body: { revision: selected.revision, ...confirm ? { confirm } : {} } }));
    await reload(); setConfirming(undefined);
    if (done) focusSoon('draft-state');
  };
  const open = (id: string) => { if (id === latest?.id) { setOlder(undefined); focusSoon('documents-title'); return; } void jobs.act('version', () => api<Draft>(`/drafts/${id}`)).then(version => { if (version) { setOlder(version); focusSoon('documents-title'); } }); };
  return <section className="card" aria-labelledby="documents-title"><header className="card-head"><div><h2 className="card-title" id="documents-title" tabIndex={-1}>CV and cover letter</h2>
    <p role="status">{writing ? `Karva is writing. You can leave this page. ${textCheck}` : draft ? `${viewingOlder ? 'Older version' : 'Version'} from ${dateFormat.format(new Date(draft.createdAt))} · ${draft.language} · ${draft.prompts.cv.name}, ${draft.prompts.letter.name}` : 'Karva adapts your CV and writes a letter from the facts you accepted.'}</p></div>
    {writing ? <LoaderCircle className="spin" /> : draft?.submittedAt && hasApplied(job.stage) ? <span className="badge approved">Sent</span> : draft ? <span className={`badge ${draft.approvedAt ? 'approved' : 'draft'}`}>{draft.approvedAt ? 'Approved' : 'To review'}</span> : null}</header>
    {failed && !writing ? <div className="card-body"><Notice tone="error">{job.history.at(-1)?.message ?? 'The documents could not be written. Try again.'}</Notice></div> : null}
    {viewingOlder ? <div className="card-body"><Notice>You’re reading an older version. <button className="link" onClick={() => { setOlder(undefined); focusSoon('documents-title'); }}>Back to the newest</button></Notice></div> : null}
    {draft ? <Editor key={draft.id} draft={draft} jobs={jobs} lock={viewingOlder ? 'This version was not approved.' : writing ? 'Karva is writing a new version.' : ''} stale={!!detail.draftStale && !viewingOlder} pdfReady={!!snapshot.pdfReady} onSaved={reload} onApprove={(selected, stale) => { if (stale || selected.issues.length) setConfirming({ draft: selected, stale }); else void approve(selected); }} onDirty={setDirty} />
      : writing ? null : <div className="card-body"><WriteForm detail={detail} snapshot={snapshot} jobs={jobs} first unsaved={false} onStarted={() => setAsked({ before: undefined, ended: false })} /></div>}
    {draft ? <div className="card-foot stack">
      <p className="helper">Written with {draft.model}{draft.checkerModel ? `, checked with ${draft.checkerModel}` : ''}</p>
      {writing ? null : <details className="source-details"><summary>Write a new version</summary><WriteForm detail={detail} snapshot={snapshot} jobs={jobs} first={false} unsaved={dirty} onStarted={() => { setOlder(undefined); setAsked({ before: latest?.id, ended: false }); }} /></details>}
      {draftVersions.length > 1 ? <details className="source-details"><summary>All versions ({draftVersions.length})</summary>
        {jobs.error('version') ? <Notice tone="error">{jobs.error('version')}</Notice> : null}{dirty ? <p className="helper">Save your changes before you open another version.</p> : null}
        <ul className="source-list">{draftVersions.map(version => <li key={version.id}><strong>{dateFormat.format(new Date(version.createdAt))}</strong><span>{[version.prompts, version.submitted ? 'marked as sent' : version.approved ? 'approved' : ''].filter(Boolean).join(' · ')}</span>
          <button className="button ghost small" disabled={dirty || jobs.busy('version') || version.id === draft.id} onClick={() => open(version.id)}>{version.id === draft.id ? 'Open now' : 'Open'}</button></li>)}</ul></details> : null}</div> : null}
    {confirming ? <Dialog title={confirming.draft.issues.length ? 'Approve with open warnings?' : 'Is everything still true?'} onClose={() => setConfirming(undefined)}><p>{confirming.stale ? 'Your profile changed after this was written. ' : ''}{confirming.draft.issues.length ? `There ${confirming.draft.issues.length === 1 ? 'is' : 'are'} still ${counted(confirming.draft.issues.length, 'warning')}. Karva couldn’t prove everything from your profile. ` : ''}Approve only if every sentence is true.</p>
      <div className="actions"><button className="button secondary" onClick={() => setConfirming(undefined)}>Go back and check</button><button className="button primary" disabled={jobs.busy(saving)} onClick={() => { void approve(confirming.draft, confirming.stale); }}>It’s true, approve</button></div></Dialog> : null}
  </section>;
}
