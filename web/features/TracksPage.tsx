import { useState } from 'react';
import { ArrowRight, Check, Pause, Play, Plus } from 'lucide-react';
import type { Profile, SearchTrack } from '../../src/domain.ts';
import { setupProgress, trackFilters, trackNames } from '../../src/facts.ts';
import type { WorkspaceController } from '../useWorkspace.ts';
import { Dialog, focusSoon, Notice, PageIntro, Steps } from '../components/Primitives.tsx';
import { addTags, TagInput } from '../components/TagInput.tsx';
import { TrackBadge } from '../components/TrackBadge.tsx';

const languages = ['English', 'German'] as const;
const employmentTypes = ['Job', 'Internship', 'Working student', 'PhD'] as const;
const newTrack = (): SearchTrack => ({ id: crypto.randomUUID(), title: '', titleDe: '', keywords: [], reason: 'Added by you.', evidenceFactIds: [], enabled: true, locations: ['Germany'], languages: ['English', 'German'], employmentTypes: ['Job', 'Internship', 'Working student'] });

function Checks<T extends string>({ legend, options, values, onChange }: { legend: string; options: readonly T[]; values: T[]; onChange: (values: T[]) => void }) {
  return <fieldset><legend>{legend}</legend><div className="checks">{options.map(option => <label key={option}><input type="checkbox" checked={values.includes(option)} onChange={event => onChange(options.filter(item => item === option ? event.target.checked : values.includes(item)))} />{option}</label>)}</div></fieldset>;
}

function TrackEditor({ track, profile, busy, onSave, onCancel, onRemove }: { track: SearchTrack; profile: Profile; busy: boolean; onSave: (track: SearchTrack) => void; onCancel: () => void; onRemove?: () => void }) {
  const names = trackNames(track);
  const [draft, setDraft] = useState<SearchTrack>({ ...track, title: names.name, titleDe: names.german ?? '' });
  const [typed, setTyped] = useState({ keywords: '', locations: '' });
  const [validation, setValidation] = useState('');
  const change = (patch: Partial<SearchTrack>) => { setDraft(previous => ({ ...previous, ...patch })); };
  const evidence = track.evidenceFactIds.map(id => profile.facts.find(fact => fact.id === id)).filter(fact => !!fact);
  const save = () => {
    const keywords = addTags(draft.keywords, typed.keywords), locations = addTags(draft.locations, typed.locations);
    const missing = [[!draft.title.trim(), 'a role'], [!keywords.length, 'a keyword'], [!locations.length, 'a location'], [!draft.languages.length, 'a language'], [!draft.employmentTypes.length, 'a job type']].flatMap(([empty, label]) => empty ? [label as string] : []);
    if (missing.length) setValidation(`Add at least ${missing.length > 1 ? `${missing.slice(0, -1).join(', ')} and ${missing.at(-1)}` : missing[0]}.`);
    else onSave({ ...draft, keywords, locations, title: draft.title.trim(), titleDe: draft.titleDe?.trim(), approved: draft.enabled });
  };
  const field = (name: string) => `${track.id}-${name}`;
  return <form onSubmit={event => { event.preventDefault(); save(); }}><div className="track-form">
    <div className="field"><label htmlFor={field('title')}>Role in English</label><input id={field('title')} value={draft.title} maxLength={100} autoFocus onChange={event => change({ title: event.target.value })} placeholder="e.g. Data engineering" /></div>
    <div className="field"><label htmlFor={field('german')}>Role in German</label><input id={field('german')} lang="de" value={draft.titleDe} maxLength={100} onChange={event => change({ titleDe: event.target.value })} placeholder="e.g. Werkstudent Data Engineering" /></div>
    <div className="field wide"><label htmlFor={field('keywords')}>Keywords</label><TagInput id={field('keywords')} values={draft.keywords} text={typed.keywords} onChange={(keywords, text) => { change({ keywords }); setTyped(previous => ({ ...previous, keywords: text })); }} placeholder="Type a word and press Enter" describedBy={field('keywords-help')} /><p id={field('keywords-help')} className="helper">Mix English and German words, up to 8.</p></div>
    <div className="field wide"><label htmlFor={field('locations')}>Places</label><TagInput id={field('locations')} values={draft.locations} text={typed.locations} onChange={(locations, text) => { change({ locations }); setTyped(previous => ({ ...previous, locations: text })); }} placeholder="Type a city and press Enter" /></div>
    <Checks legend="Job types" options={employmentTypes} values={draft.employmentTypes} onChange={values => change({ employmentTypes: values })} />
    <Checks legend="Posting languages" options={languages} values={draft.languages} onChange={values => change({ languages: values })} />
    <div className="track-reason wide"><span className="caption">Why this track</span><p>{track.reason}</p>{evidence.length ? <p>Based on: {evidence.map(fact => `${fact.label}${fact.status === 'accepted' ? '' : fact.status === 'excluded' ? ' (excluded)' : ' (not checked yet)'}`).join(', ')}</p> : null}</div>
  </div>
    {validation ? <Notice tone="error">{validation}</Notice> : null}
    <div className="actions card-actions"><button className="button primary" disabled={busy}>{draft.enabled ? 'Save and approve' : 'Save'}</button><button type="button" className="button ghost" onClick={onCancel}>Cancel</button>
      {onRemove ? <button type="button" className="button ghost danger end" disabled={busy} onClick={onRemove}>Remove track</button> : null}</div>
  </form>;
}

function TrackList({ profile, controller }: { profile: Profile; controller: WorkspaceController }) {
  const [editing, setEditing] = useState<string[]>([]);
  const [adding, setAdding] = useState<SearchTrack>();
  const [removing, setRemoving] = useState<SearchTrack>();
  const busy = controller.busy || controller.running;
  const { tracks } = profile;
  const store = (next: SearchTrack[]) => controller.saveProfile({ ...profile, tracks: next });
  const replace = async (track: SearchTrack) => { const saved = await store(tracks.map(item => item.id === track.id ? track : item)); if (saved) focusSoon(`track-${track.id}`); return saved; };
  const close = (id: string) => { setEditing(previous => previous.filter(item => item !== id)); focusSoon(`track-${id}`); };
  const drafts = tracks.filter(track => track.enabled && !track.approved);
  return <section className="card" aria-labelledby="tracks-title">
    <header className="card-head"><div><h2 id="tracks-title" className="card-title" tabIndex={-1}>Your tracks</h2><p>{drafts.length ? `${drafts.length} waiting for your approval` : tracks.length ? 'Nothing waiting for approval' : 'None yet'}</p></div>
      <div className="actions">{drafts.length > 1 ? <button className="button secondary small" disabled={busy} onClick={() => { void store(tracks.map(track => track.enabled ? { ...track, approved: true } : track)).then(() => focusSoon('tracks-title')); }}>Approve all</button> : null}
        <button className="button secondary small" disabled={!!adding || tracks.length >= 10} onClick={() => setAdding(newTrack())}><Plus />Add track</button></div></header>
    <ul className="rows">
      {adding ? <li><TrackEditor track={adding} profile={profile} busy={busy} onCancel={() => { setAdding(undefined); focusSoon('tracks-title'); }} onSave={track => { void store([track, ...tracks]).then(saved => { if (saved) { setAdding(undefined); focusSoon(`track-${track.id}`); } }); }} /></li> : null}
      {tracks.map(track => {
        const { name, german } = trackNames(track); const open = editing.includes(track.id);
        return <li key={track.id} id={`track-${track.id}`} tabIndex={-1} className="track-item"><div className="track-row"><strong>{name}</strong><span lang="de">{german}</span><TrackBadge track={track} />
          <div className="row-actions">{open ? null : <>
            {track.enabled && !track.approved ? <button className="button secondary small" disabled={busy} onClick={() => { void replace({ ...track, approved: true }); }} aria-label={`Approve ${name}`}><Check />Approve</button> : null}
            <button className="button ghost small" disabled={busy} onClick={() => setEditing([...editing, track.id])} aria-label={`Edit ${name}`}>Edit</button>
            <button className="icon-button" disabled={busy} title={track.enabled ? 'Pause track' : 'Resume track'} aria-label={`${track.enabled ? 'Pause' : 'Resume'} ${name}`} onClick={() => { void replace({ ...track, enabled: !track.enabled }); }}>{track.enabled ? <Pause /> : <Play />}</button></>}</div>
            {open ? null : <p className="filters">{trackFilters(track)}</p>}</div>
          {open ? <TrackEditor track={track} profile={profile} busy={busy} onCancel={() => close(track.id)} onRemove={() => { controller.setError(''); setRemoving(track); }} onSave={next => { void replace(next).then(saved => { if (saved) close(track.id); }); }} /> : null}
        </li>;
      })}
    </ul>
    <p className="card-note"><span>Karva searches for jobs in your approved tracks.</span><a className="link" href="#/jobs">Go to jobs <ArrowRight /></a></p>
    {removing ? <Dialog title={`Remove “${trackNames(removing).name}”?`} error={controller.error} onClose={() => setRemoving(undefined)}><p className="helper">This deletes the track. Pause it instead if you might want it later.</p>
      <div className="actions"><button className="button secondary" onClick={() => setRemoving(undefined)}>Cancel</button><button className="button primary" disabled={busy} onClick={() => { void store(tracks.filter(track => track.id !== removing.id)).then(saved => { if (saved) { setRemoving(undefined); focusSoon('tracks-title'); } }); }}>Remove track</button></div></Dialog> : null}
  </section>;
}

export function TracksPage({ controller }: { controller: WorkspaceController }) {
  const workspace = controller.workspace!;
  const profile = setupProgress(workspace).imported ? workspace.draft : undefined;
  return <div className="page">
    <PageIntro title="Search tracks">Each track is one kind of job Karva should look for.</PageIntro>
    {controller.error ? <Notice tone="error">{controller.error}</Notice> : null}
    <Steps workspace={workspace} current="tracks" />
    {profile ? <TrackList key={profile.id} profile={profile} controller={controller} />
      : <section className="card"><header className="card-head"><div><h2 className="card-title">Start with your CV</h2><p>Karva suggests search tracks once it has analysed your CV.</p></div><a className="button primary" href="#/profile">{workspace.document ? 'Analyse CV' : 'Import CV'} <ArrowRight /></a></header></section>}
  </div>;
}
