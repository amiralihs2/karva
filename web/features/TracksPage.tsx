import { useEffect, useState } from 'react';
import { Search, ArrowRight, Check, Plus, X } from 'lucide-react';
import type { Profile, SearchTrack } from '../../src/domain.ts';
import type { WorkspaceController } from '../useWorkspace.ts';
import { Notice, Steps } from '../components/Primitives.tsx';

function TrackEditor({ profile, controller }: { profile: Profile; controller: WorkspaceController }) {
  const [tracks, setTracks] = useState(profile.tracks);
  const [saved, setSaved] = useState(false);
  const [validation, setValidation] = useState('');
  useEffect(() => { setTracks(profile.tracks); }, [profile]);
  const update = (id: string, patch: Partial<SearchTrack>) => { setSaved(false); setTracks(previous => previous.map(track => track.id === id ? { ...track, ...patch } : track)); };
  return <form onSubmit={event => { event.preventDefault(); setValidation(''); void controller.saveProfile({ ...profile, tracks: tracks.map(track => {
    const original = profile.tracks.find(item => item.id === track.id);
    return original === track ? track : { ...track, approved: false };
  }) }).then(success => setSaved(success)); }}>
    <div className="track-list">{tracks.map((track, index) => <section className="panel track-editor" key={track.id}><div className="section-heading"><div className="track-title"><Search /><h2>Search direction {index + 1}</h2></div><label className="toggle-label"><input type="checkbox" checked={track.enabled} onChange={event => update(track.id, { enabled: event.target.checked })} />Include in my plan</label></div>
      <div className="track-form"><label>Role or search title<input value={track.title} onChange={event => update(track.id, { title: event.target.value })} maxLength={100} required /></label><label>German search title<input value={track.titleDe ?? ''} onChange={event => update(track.id, { titleDe: event.target.value })} maxLength={100} placeholder="e.g. Werkstudent Data Engineering" /></label><label>Locations<input value={track.locations.join(', ')} onChange={event => update(track.id, { locations: event.target.value.split(',').map(value => value.trim()) })} maxLength={400} required /><span className="helper">Separate locations with commas.</span></label>
      <label className="full-width">Search keywords<input value={track.keywords.join(', ')} onChange={event => update(track.id, { keywords: event.target.value.split(',').map(value => value.trim()) })} maxLength={700} required /><span className="helper">English and German variations, separated by commas.</span></label>
      <fieldset><legend>Posting languages</legend>{(['English', 'German'] as const).map(language => <label className="checkbox-label" key={language}><input type="checkbox" checked={track.languages.includes(language)} onChange={event => update(track.id, { languages: event.target.checked ? [...track.languages, language] : track.languages.filter(value => value !== language) })} />{language}</label>)}</fieldset>
      <fieldset><legend>Opportunity types</legend>{(['Job', 'Internship', 'Working student', 'PhD'] as const).map(type => <label className="checkbox-label" key={type}><input type="checkbox" checked={track.employmentTypes.includes(type)} onChange={event => update(track.id, { employmentTypes: event.target.checked ? [...track.employmentTypes, type] : track.employmentTypes.filter(value => value !== type) })} />{type}</label>)}</fieldset></div>
      <div className="track-reason"><SparklesLabel /><p>{track.reason}</p><div className="evidence-tags">{track.evidenceFactIds.map(id => profile.facts.find(fact => fact.id === id)).filter(Boolean).map(fact => <span key={fact!.id}>{fact!.label}{fact!.status === 'accepted' ? <Check /> : <span>· review needed</span>}</span>)}</div></div>
      <button type="button" className="text-button remove-track" onClick={() => { setTracks(previous => previous.filter(item => item.id !== track.id)); setSaved(false); }}><X />Remove direction</button>
    </section>)}</div>
    {!tracks.length ? <Notice>No search directions selected. You can add one based on your own interests.</Notice> : null}
    <div className="track-footer"><button className="button secondary" type="button" disabled={tracks.length >= 10} onClick={() => { setTracks(previous => [...previous, { id: crypto.randomUUID(), title: '', titleDe: '', keywords: [], reason: 'Added by you.', evidenceFactIds: [], enabled: true, locations: ['Germany'], languages: ['English', 'German'], employmentTypes: ['Job', 'Internship', 'Working student'] }]); setSaved(false); }}><Plus />Add a direction</button>
      <button className="button primary" disabled={controller.busy} onClick={event => { if (tracks.some(track => !track.locations.every(Boolean) || !track.keywords.every(Boolean) || !track.keywords.length || !track.languages.length || !track.employmentTypes.length)) { event.preventDefault(); setValidation('Each direction needs keywords, a location, a language and an opportunity type.'); } }}><Check />{saved ? 'Directions saved' : 'Save directions'}</button></div>
      {validation ? <Notice error>{validation}</Notice> : null}{saved ? <p className="helper" role="status">Saved to your profile draft. <a href="#/profile">Review and accept the profile</a> before using these directions.</p> : null}
  </form>;
}
function SparklesLabel() { return <h3 className="subtle-label">Why AI suggested this</h3>; }
export function TracksPage({ controller }: { controller: WorkspaceController }) {
  const profile = controller.workspace?.draft;
  return <><header className="page-heading"><h1>Shape your search</h1><p>AI suggests the direction. You set the boundaries.</p></header>{controller.error ? <Notice error>{controller.error}</Notice> : null}<Steps current={profile ? 2 : 0} />
    {profile ? <><Notice>These are editable search plans. Automated job discovery comes in the next milestone.</Notice><TrackEditor profile={profile} controller={controller} /></> : <section className="panel empty-state"><Search /><h2>Start with your experience</h2><p>Analyze your CV to get suggested roles and keywords grounded in your profile.</p><a className="button primary" href="#/profile">Import your CV<ArrowRight /></a></section>}
  </>;
}
