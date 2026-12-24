import type { Fact, SearchTrack, Workspace } from '../src/domain.ts';
import { cleanValue, setupProgress, trackNames } from '../src/facts.ts';
import type { BoardProvider, DraftIssue, JobSummary, Match, PipelineStep, SearchRun, Stage } from '../src/jobs/types.ts';

// Pure helpers for the job screens. Only types come from src/jobs/types.ts, so its schemas stay out of the web bundle.

export const stageLabels: Record<Stage, string> = { new: 'New', saved: 'Saved', preparing: 'Preparing', applied: 'Applied', interview: 'Interview', offer: 'Offer', rejected: 'Rejected', withdrawn: 'Withdrawn', dismissed: 'Dismissed' };
export const applicationStages: Stage[] = ['saved', 'preparing', 'applied', 'interview', 'offer', 'rejected', 'withdrawn'];
export const verdictBadges = { apply: ['Apply', 'approved'], maybe: ['Maybe', 'draft'], skip: ['Skip', ''] } as const;
export const providerNames: Record<BoardProvider, string> = { greenhouse: 'Greenhouse', lever: 'Lever', ashby: 'Ashby', personio: 'Personio', smartrecruiters: 'SmartRecruiters', recruitee: 'Recruitee' };
const sourceNames: Record<string, string> = { arbeitnow: 'Arbeitnow', himalayas: 'Himalayas', adzuna: 'Adzuna', companies: 'Company career pages', user: 'Added by you', manual: 'Added by you', ...providerNames };
export const sourceName = (source: string) => sourceNames[source.toLowerCase()] ?? source;

const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString('en-GB')} ${count === 1 ? one : many}`;
export { plural as counted };

const dayFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'Europe/Berlin' });
const yearFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Berlin' });
const isoFormat = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Europe/Berlin' });
/** Today's date in Germany as YYYY-MM-DD, the same shape as a next step's date. */
export const today = (now = new Date()) => isoFormat.format(now);
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;
const daysAgo = (days: number) => days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;

export function ago(at: string, now = new Date()) {
  const time = Date.parse(at);
  if (Number.isNaN(time)) return '';
  const day = dayOf(at);
  const days = dayNumber(today(now)) - dayNumber(day);
  if (days > 30) return `on ${(day.slice(0, 4) === today(now).slice(0, 4) ? dayFormat : yearFormat).format(new Date(time))}`;
  // Some sources give a day without a time; hours would be made up.
  if (day === at) return daysAgo(days);
  const minutes = Math.floor((now.getTime() - time) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  return minutes < 24 * 60 ? `${Math.floor(minutes / 60)} h ago` : daysAgo(Math.max(1, days));
}
/** The day in Germany for a date input. */
export const dayOf = (at: string) => /^\d{4}-\d{2}-\d{2}$/.test(at) ? at : today(new Date(at));
export const jobAge = (job: { postedAt?: string; foundAt: string }, now?: Date) => job.postedAt && ago(job.postedAt, now) ? ago(job.postedAt, now) : `found ${ago(job.foundAt, now)}`;

export function dueState(date: string, now = new Date()): { label: string; due: boolean } {
  const days = dayNumber(date) - dayNumber(today(now));
  const label = dayFormat.format(new Date(`${date}T12:00:00Z`));
  return days < 0 ? { label: `Was due ${label}`, due: true } : days === 0 ? { label: 'Due today', due: true } : { label: days === 1 ? 'Due tomorrow' : `Due ${label}`, due: false };
}

/** Addresses come from job sites, so only web links may become clickable. */
export function webUrl(url: string | undefined) {
  try { const parsed = new URL(url ?? ''); return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : undefined; }
  catch { return undefined; }
}

export type JobView = 'best' | 'all' | 'dismissed';
const openStages: Stage[] = ['new', 'saved', 'preparing'], closedStages: Stage[] = ['rejected', 'withdrawn', 'dismissed'];
export const hasApplied = (stage: Stage) => !openStages.includes(stage) && stage !== 'dismissed';
/** The date of the next step while there is still something to do for the job. */
export const nextDate = (job: Pick<JobSummary, 'stage' | 'nextActionAt'>) => closedStages.includes(job.stage) ? undefined : job.nextActionAt;
/** The server knows which old results the next search renews. Offline jobs or jobs of a removed track keep the hint on their own page. */
export const hasOldChecks = (jobs: Pick<JobSummary, 'match'>[]) => jobs.some(job => job.match?.recheck);
/** Requirements without a quote in the posting are left out. From a third of them on, or three, the result needs a warning. */
export function leftOut({ dropped = 0, requirements }: Pick<Match, 'dropped' | 'requirements'>) {
  return dropped ? { count: dropped, uncertain: dropped >= 3 || dropped * 3 >= dropped + requirements.length } : undefined;
}
export const inView = (job: Pick<JobSummary, 'stage' | 'match'>, view: JobView) => view === 'dismissed' ? job.stage === 'dismissed'
  : view === 'all' ? job.stage !== 'dismissed' : openStages.includes(job.stage) && !!job.match && job.match.verdict !== 'skip';
const group = (job: JobSummary) => !job.match ? 1 : job.match.verdict === 'skip' ? 2 : 0;
/** Good matches first, then postings nobody has checked, then the ones that do not fit. */
export const byFit = (a: JobSummary, b: JobSummary) => group(a) - group(b) || (b.match?.score ?? b.relevance) - (a.match?.score ?? a.relevance)
  || (b.postedAt ?? b.foundAt).localeCompare(a.postedAt ?? a.foundAt);
export function searchJobs(jobs: JobSummary[], options: { view: JobView; track: string; text: string }) {
  const words = options.text.toLowerCase().split(/\s+/).filter(Boolean);
  return jobs.filter(job => inView(job, options.view) && (!options.track || job.trackIds.includes(options.track))
    && (!words.length || (text => words.every(word => text.includes(word)))(`${job.title} ${job.company} ${job.location}`.toLowerCase()))).sort(byFit);
}
export const dueJobs = (jobs: JobSummary[], now = new Date()) => jobs.filter(job => (nextDate(job) ?? '9') <= today(now)).sort((a, b) => a.nextActionAt!.localeCompare(b.nextActionAt!));
export const isFresh = (job: Pick<JobSummary, 'stage' | 'foundAt'>, now = new Date()) => job.stage === 'new' && now.getTime() - Date.parse(job.foundAt) < 24 * 3_600_000;

export const newLeads = (count: number) => plural(count, 'new company or post', 'new companies and posts');
/** Search words leave the computer, so every place that explains Scout says the same. */
export const scoutShares = 'To find companies and posts, Scout lets ChatGPT search the web with your search tracks, field of study, skills and languages.';

/** The check finds many invented claims, not all, so no text may promise more. */
export const textCheck = 'Karva checks the text against your profile, but it can miss things. Read it before you approve.';

export const pipelineSteps: PipelineStep[] = ['collect', 'filter', 'scout', 'match', 'write'];
export function runResult(run: SearchRun) {
  const read = run.sources.reduce((sum, source) => sum + source.fetched, 0), kept = run.sources.reduce((sum, source) => sum + source.kept, 0);
  return [`${read.toLocaleString('en-GB')} read`, `${kept.toLocaleString('en-GB')} fit your tracks`, `${run.added.toLocaleString('en-GB')} new`, `${run.matched.toLocaleString('en-GB')} checked`,
    ...run.drafted ? [`documents written for ${run.drafted}`] : [], ...run.leads ? [newLeads(run.leads)] : []].join(', ');
}
/** What a finished or stopped search must say openly. What the card already says is not repeated. */
export function runNotes(run: SearchRun, connected = true) {
  return { stopped: run.aiStopped, notes: run.notes.filter(note => note !== run.aiStopped && (connected || !note.startsWith('ChatGPT is not connected'))), nothingRead: run.status === 'completed' && !run.sources.length };
}

/** Where the user removes what blocks a search. */
export function searchSetup(workspace: Workspace) {
  const progress = setupProgress(workspace);
  return !workspace.accepted ? { href: '#/profile', label: progress.imported ? 'Finish your profile' : 'Import your CV' } : { href: '#/tracks', label: 'Open search tracks' };
}

const typeWords: Partial<Record<SearchTrack['employmentTypes'][number], string>> = { Internship: 'Praktikum', 'Working student': 'Werkstudent', PhD: 'PhD' };
/** Public search pages the user opens in the browser. Karva never reads them. */
export function searchLinks(track: SearchTrack) {
  const { name, german } = trackNames(track);
  const types = track.employmentTypes.includes('Job') ? [] : track.employmentTypes.flatMap(type => typeWords[type] ?? []);
  // Both sites take one place per search; several places become all of Germany.
  const place = track.locations.length === 1 && !/^(remote|germany|deutschland)$/i.test(track.locations[0].trim()) ? track.locations[0].trim() : undefined;
  const linkedin = new URL('https://www.linkedin.com/jobs/search/');
  linkedin.search = new URLSearchParams({ keywords: types.length ? `${name} (${types.join(' OR ')})` : name, location: place ? `${place}, Germany` : 'Germany', f_TPR: 'r86400', sortBy: 'DD' }).toString();
  const agency = new URL('https://www.arbeitsagentur.de/jobsuche/suche');
  agency.search = new URLSearchParams({ angebotsart: '1', was: german ?? name, ...place ? { wo: place } : {}, veroeffentlichtseit: '1' }).toString();
  return { linkedin: linkedin.href, agency: agency.href };
}

export const isBoard = (source: string): source is BoardProvider => Object.hasOwn(providerNames, source);

const emailPattern = /[^\s@<>()|,;:]+@[^\s@<>()|,;:]+\.[a-z]{2,}/i, phonePattern = /\+?\(?\d[\d\s()/.-]{6,}\d/;
const nameLabel = /\bname\b/i, phoneLabel = /phone|mobile|telefon|handy|\btel\b|contact|kontakt/i, fullName = /^\p{Lu}[\p{L}'’.-]+(?: \p{L}[\p{L}'’.-]*){1,4}$/u;
/** Name, e-mail and phone from the accepted facts, for copying into an application form. */
export function contactDetails(facts: Fact[]) {
  const parts = facts.filter(fact => fact.category === 'identity' && fact.status === 'accepted')
    .flatMap(fact => fact.fields?.length ? fact.fields.map(field => ({ label: field.label, value: cleanValue(field.value) })) : [{ label: fact.label, value: cleanValue(fact.value) }]);
  const email = parts.map(part => part.value.match(emailPattern)?.[0]).find(Boolean);
  const phone = parts.filter(part => phoneLabel.test(part.label)).map(part => part.value.match(phonePattern)?.[0].trim()).find(Boolean);
  const name = parts.find(part => nameLabel.test(part.label) && !/user|company|firm/i.test(part.label) && !emailPattern.test(part.value) && !/\d/.test(part.value))?.value
    ?? parts.find(part => fullName.test(part.value) && !/location|address|city|nation|citizen|ort\b|permit|status|company|firm|employer|user/i.test(part.label))?.value;
  return [['Name', name], ['E-mail', email], ['Phone', phone]].flatMap(([label, value]) => value ? [{ label: label!, value }] : []);
}

export const emptyJob = { title: '', company: '', url: '', location: '', description: '' };
export type JobInput = typeof emptyJob;
type JobForm = { start: JobInput; value: JobInput };
/** Each Scout post has its own form, so pasting one job never replaces what was typed for another. */
export type JobForms = { open?: string; forms: Record<string, JobForm> };
export function showForm({ forms }: JobForms, prefill?: Partial<JobInput>): JobForms {
  const start = { ...emptyJob, ...prefill }, open = prefill ? [start.url, start.title, start.company].join('|') : '';
  return { open, forms: { ...forms, [open]: forms[open] ?? { start, value: start } } };
}
export const clearForm = ({ open = '', forms: { [open]: _, ...forms } }: JobForms): JobForms => ({ forms });
/** Only what the user typed counts, not the text Karva filled in. */
export const hasTyped = ({ forms }: JobForms) => Object.values(forms).some(({ start, value }) => (Object.keys(start) as (keyof JobInput)[]).some(key => value[key].trim() !== start[key].trim()));

/** Issues that point at a sentence are shown there; the rest go above the text. */
export function placeIssues(issues: DraftIssue[], places: string[]) {
  const known = new Set(places);
  return { at: (place: string) => issues.filter(issue => issue.where === place), elsewhere: issues.filter(issue => !known.has(issue.where)) };
}
