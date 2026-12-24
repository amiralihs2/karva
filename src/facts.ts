import type { Fact, SearchTrack, Workspace } from './domain.ts';

export type DisplayField = { label: string; value: string; confirmed?: boolean };

export const isConfirmedDegree = (fact: Pick<Fact, 'category' | 'value' | 'origin'>) =>
  fact.category === 'education' && fact.origin !== 'confirmation' && /m\.?\s?sc\.?|master/i.test(fact.value);

const degreeKey = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** A confirmation applies only to the degree it names ("M.Sc." must not mark a completed Master of Arts). */
export const matchesConfirmation = (fact: Pick<Fact, 'value' | 'label'>, degree: string) => {
  const key = degreeKey(degree);
  return !!key && (` ${degreeKey(fact.value)} `.includes(` ${key} `) || ` ${degreeKey(fact.label)} `.includes(` ${key} `));
};

// Older drafts carry model commentary inside values ("as listed", "in progress as explicitly confirmed").
// Only the commentary is removed; a real "in progress" status stays in the value.
const commentary = /\s*\bas (?:explicitly )?(?:confirmed|listed|stated(?: in the CV)?)\b\.?/gi;
const progressNote = /\s*(?:[·,;]\s*in progress|\(in progress\))/gi;
const period = /\b(?:\d{4}|present|heute)\b/i;
const sentenceBreak = /(?<=(?:[a-z]{3,}|\d{4}|\))\.)\s+(?=[A-Z])/;

export function cleanValue(value: string) {
  const cleaned = value.replace(commentary, (match, offset: number, text: string) =>
    match.trim().endsWith('.') && text.slice(offset + match.length).trim() ? '.' : '').replace(/\s+/g, ' ').trim();
  const trimmed = cleaned.replace(/[\s,;·]+$/, '');
  // Keep the period of abbreviations such as "M.Sc." or "Example Inc.".
  const keepPeriod = /(?:\.[A-Za-z]+|\b(?:Inc|Ltd|Corp|Co|Bros|Univ|Dept|e\.V))\.$/.test(trimmed);
  return sentenceBreak.test(cleaned) || keepPeriod ? trimmed : trimmed.replace(/\.$/, '');
}

/** Splits quoted CV text into lines and tab-separated segments, keeping the CV's own layout. */
export function quoteSegments(text: string) {
  return text.split(/\r?\n/).map(line => line.split(/\t+/).map(part => part.trim().replace(/\s+/g, ' ')).filter(Boolean)).filter(line => line.length);
}

/** Education and experience quotes shaped "Title<TAB>Period / Organisation" can be split without the model. */
function fieldsFromEvidence(fact: Fact): DisplayField[] | undefined {
  if (fact.category !== 'education' && fact.category !== 'experience') return;
  const [first, second] = quoteSegments(fact.evidence);
  if (first?.length !== 2 || !period.test(first[1]) || second?.length !== 1) return;
  const [title, dates] = first;
  const parts = title.split(/\s+[—–]\s+/);
  const heading: DisplayField[] = fact.category === 'education'
    ? parts.length === 2 ? [{ label: 'Degree', value: parts[0] }, { label: 'Focus', value: parts[1] }] : [{ label: 'Degree', value: title }]
    : [{ label: 'Role', value: title }];
  const fields = [...heading, { label: fact.category === 'education' ? 'Institution' : 'Employer', value: second[0] }, { label: 'Period', value: dates }];
  const details = cleanValue(fact.value).split(sentenceBreak).slice(1).join(' ');
  return details ? [...fields, { label: 'Details', value: details }] : fields;
}

export function factFields(fact: Fact, facts: Fact[]): DisplayField[] {
  const confirmed = isConfirmedDegree(fact) && facts.some(item => item.origin === 'confirmation' && item.status === 'accepted'
    && matchesConfirmation(fact, item.label.replace(/\s*status$/i, '')));
  if (fact.origin === 'user') return [{ label: fact.label, value: fact.value }];
  const fields = fact.fields?.map(field => ({ ...field, value: cleanValue(field.value) })) ?? fieldsFromEvidence(fact)
    ?? [{ label: fact.label, value: confirmed ? cleanValue(fact.value).replace(progressNote, '') : cleanValue(fact.value) }];
  return confirmed ? [...fields.filter(field => field.label !== 'Status'), { label: 'Status', value: 'In progress', confirmed: true }] : fields;
}

const employmentPrefix = /^(?:working student|werkstudent(?:in)?|internship|praktikum|job)\s*[—–-]\s*/i;

/** Short English name and German title; older drafts stored both as "Working Student — X / Werkstudent Y". */
export function trackNames(track: Pick<SearchTrack, 'title' | 'titleDe'>) {
  // Tracks with a titleDe property (even empty) are new or user-edited: their title is shown as written.
  if (track.titleDe !== undefined || !employmentPrefix.test(track.title)) return { name: track.title, german: track.titleDe?.trim() || undefined };
  const [english, ...german] = track.title.split(/\s+\/\s+/);
  return { name: english.replace(employmentPrefix, '').trim() || english, german: german.join(' / ').trim() || undefined };
}

/** A quote that is missing from the CV. Quotes that merely occur more than once are still supported. */
export const isUnsupported = (fact: Fact) => fact.origin !== 'confirmation' && !fact.evidenceValid;

/** Where the user really is in setup, so no step is ticked before its work is done. */
export function setupProgress({ document, draft, accepted }: Pick<Workspace, 'document' | 'draft' | 'accepted'>) {
  const current = document && draft?.documentId === document.id ? draft : undefined;
  const pending = current?.facts.filter(fact => fact.status === 'pending').length ?? 0;
  const included = current?.tracks.filter(track => track.enabled) ?? [];
  const draftTracks = included.filter(track => !track.approved).length;
  // Track edits also raise the revision, so acceptance compares the facts themselves.
  const profileAccepted = !!current && accepted?.id === current.id && JSON.stringify(accepted.facts) === JSON.stringify(current.facts);
  return { imported: !!current, pending, reviewed: !!current && !pending, profileAccepted, draftTracks, tracksReady: included.length > 0 && !draftTracks };
}

export const trackFilters = (track: SearchTrack) => [...track.employmentTypes, track.locations.join(', ')].join(' · ');

/** Filters shared by every track, shown once instead of on each row. */
export function sharedTrackFilters(tracks: SearchTrack[]) {
  const first = tracks[0] && trackFilters(tracks[0]);
  return first && tracks.every(track => trackFilters(track) === first) ? first : undefined;
}
