import type { Fact, SearchTrack, Workspace } from '../src/domain.ts';
import { cleanValue, setupProgress, trackNames } from '../src/facts.ts';
import type { BoardProvider, Company, CvCheck, DraftIssue, Job, JobsSnapshot, JobSummary, KeywordCheck, Match, PipelineStep, SearchRun, Stage } from '../src/jobs/types.ts';

// Pure helpers for the job screens. Only types come from src/jobs/types.ts, so its schemas stay out of the web bundle.

export const stageLabels: Record<Stage, string> = { new: 'New', saved: 'Saved', preparing: 'Preparing', applied: 'Applied', interview: 'Interview', offer: 'Offer', rejected: 'Rejected', withdrawn: 'Withdrawn', dismissed: 'Dismissed' };
export const applicationStages: Stage[] = ['saved', 'preparing', 'applied', 'interview', 'offer', 'rejected', 'withdrawn'];
export const verdictBadges = { apply: ['Apply', 'approved'], maybe: ['Maybe', 'draft'], skip: ['Skip', ''] } as const;
export const providerNames: Record<BoardProvider, string> = { greenhouse: 'Greenhouse', lever: 'Lever', ashby: 'Ashby', personio: 'Personio', smartrecruiters: 'SmartRecruiters', recruitee: 'Recruitee' };
const sourceNames: Record<string, string> = { arbeitnow: 'Arbeitnow', himalayas: 'Himalayas', adzuna: 'Adzuna', jooble: 'Jooble', companies: 'Company career pages', user: 'Added by you', manual: 'Added by you', ...providerNames };
export const sourceName = (source: string) => sourceNames[source.toLowerCase()] ?? source;
/** The first history line of a job from a fixed career site says which site it was. */
export function eventText(message: string, job: Pick<Job, 'companyId'>, companies: Company[]) {
  const feed = message === 'Found on the company’s career page.' && companies.find(company => company.provider === 'feed' && company.id === job.companyId);
  return feed ? `Found on the career page of ${feed.name}.` : message;
}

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
const germanCities: Record<string, string> = { munich: 'München', cologne: 'Köln', nuremberg: 'Nürnberg', hanover: 'Hannover', brunswick: 'Braunschweig' };
/** lastDay: the address itself asks for the last 24 hours. XING documents no such setting. */
export const searchSites = [
  { id: 'linkedin', name: 'LinkedIn', lastDay: true }, { id: 'agency', name: 'Arbeitsagentur', lastDay: true }, { id: 'indeed', name: 'Indeed', lastDay: true },
  { id: 'stepstone', name: 'StepStone', lastDay: true }, { id: 'xing', name: 'XING', lastDay: false },
] as const;
/** Public search pages the user opens in the browser. Karva never reads them. */
export function searchLinks(track: SearchTrack): Record<(typeof searchSites)[number]['id'], string> {
  const { name, german } = trackNames(track), title = german ?? name;
  const types = track.employmentTypes.includes('Job') ? [] : track.employmentTypes.flatMap(type => typeWords[type] ?? []);
  const either = types.length ? ` (${types.join(' OR ')})` : '';
  // StepStone and XING know no OR, so only a single type of job narrows the search there.
  const words = types.length === 1 && !title.toLowerCase().includes(types[0].toLowerCase()) ? `${types[0]} ${title}` : title;
  // The sites take one place per search; several places become all of Germany.
  const place = track.locations.length === 1 && !/^(remote|germany|deutschland)$/i.test(track.locations[0].trim()) ? track.locations[0].trim() : undefined;
  const city = place && (germanCities[place.toLowerCase()] ?? place);
  const link = (address: string, query: Record<string, string>) => { const url = new URL(address); url.search = new URLSearchParams(query).toString(); return url.href; };
  const path = (text: string) => encodeURIComponent(text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, ''));
  return {
    linkedin: link('https://www.linkedin.com/jobs/search/', { keywords: `${name}${either}`, location: place ? `${place}, Germany` : 'Germany', f_TPR: 'r86400', sortBy: 'DD' }),
    agency: link('https://www.arbeitsagentur.de/jobsuche/suche', { angebotsart: '1', was: title, ...city ? { wo: city, umkreis: '25' } : {}, veroeffentlichtseit: '1' }),
    indeed: link('https://de.indeed.com/jobs', { q: `${title}${types.some(type => title.toLowerCase().includes(type.toLowerCase())) ? '' : either}`, ...city ? { l: city, radius: '25' } : {}, fromage: '1', sort: 'date' }),
    stepstone: link(`https://www.stepstone.de/jobs/${path(words)}${city ? `/in-${path(city)}` : ''}`, { ...city ? { radius: '30' } : {}, ag: 'age_1' }),
    xing: link('https://www.xing.com/jobs/search', { keywords: words, ...city ? { location: city, radius: '20' } : {} }),
  };
}

export const isBoard = (source: string): source is BoardProvider => Object.hasOwn(providerNames, source);

export const sourceGroups = ['platform', 'company', 'research', 'health', 'own'] as const;
export type SourceGroup = typeof sourceGroups[number];
export const groupNames: Record<SourceGroup, string> = { platform: 'Job sites', company: 'Big companies and start-ups', research: 'Universities and research', health: 'Health and AI', own: 'Your own' };
/** Job sites Karva asks directly. They are switched in the settings, not in the company list. */
export const jobSites = [{ key: 'arbeitnow', name: 'Arbeitnow' }, { key: 'himalayas', name: 'Himalayas (remote jobs)' }, { key: 'adzuna', name: 'Adzuna' }, { key: 'jooble', name: 'Jooble' }] as const;
export type JobSite = typeof jobSites[number]['key'];
/** Job sites that need the user's own key. The address must lead to a key that works for Germany: Jooble gives keys out per country. */
export const keySites = [
  { site: 'adzuna', name: 'Adzuna', url: 'https://developer.adzuna.com', fields: [['adzunaAppId', 'App ID'], ['adzunaAppKey', 'App key']] },
  { site: 'jooble', name: 'Jooble', url: 'https://de.jooble.org/api/about', help: 'The key must be for Germany.', fields: [['joobleKey', 'Key']] },
] as const;
export type KeySite = typeof keySites[number]['site'];
/** When each key was last changed. */
export type KeysSaved = Partial<Record<KeySite, string>>;
/** A search that started before the key was changed says nothing about the new key. */
export const beforeKey = (run: Pick<SearchRun, 'startedAt'> | undefined, source: string, saved: KeysSaved) => { const at = saved[source as KeySite]; return !!at && (!run || Date.parse(run.startedAt) < Date.parse(at)); };
export type SourceRow = {
  id: string; name: string; group: SourceGroup; enabled: boolean; site?: JobSite; company?: Company; needsKey?: boolean; newKey?: boolean;
  openJobs?: number; checkedAt?: string; error?: string; pausedUntil?: string;
};
const groupOf = (company: Company): SourceGroup => company.provider === 'feed' || company.origin === 'starter' ? company.group ?? 'company' : 'own';
const clockFormat = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
const paused = (row: SourceRow, now: Date) => !!row.pausedUntil && Date.parse(row.pausedUntil) > now.getTime();
const troubled = (row: SourceRow, now: Date) => paused(row, now) || !!row.error;

/** Everything Karva can read, as one list. Sources with a problem come first in their group, then by name. */
export function sourceRows({ settings, companies, run, adzunaReady, joobleReady }: Pick<JobsSnapshot, 'settings' | 'companies' | 'run' | 'adzunaReady' | 'joobleReady'>, now = new Date(), saved: KeysSaved = {}): SourceRow[] {
  const sites = jobSites.map(({ key, name }): SourceRow => {
    const needsKey = key === 'adzuna' ? !adzunaReady : key === 'jooble' && !joobleReady, newKey = !needsKey && beforeKey(run, key, saved), report = newKey ? undefined : run?.sources.find(source => source.source === key);
    return { id: key, name, group: 'platform', site: key, needsKey, newKey, enabled: !needsKey && settings.sources[key] !== false, ...report && !needsKey ? { checkedAt: run!.finishedAt ?? run!.startedAt, ...report.error || report.status === 'failed' ? { error: report.error ?? 'Did not answer.' } : {} } : {} };
  });
  return [...sites, ...companies.map((company): SourceRow => ({ id: company.id, name: company.name, group: groupOf(company), company, enabled: company.enabled, openJobs: company.openJobs, checkedAt: company.checkedAt, error: company.error, pausedUntil: company.pausedUntil }))]
    .sort((a, b) => Number(troubled(b, now)) - Number(troubled(a, now)) || a.name.localeCompare(b.name, 'de', { numeric: true }));
}
export const findSources = (rows: SourceRow[], text: string) => { const words = text.toLowerCase().split(/\s+/).filter(Boolean); return rows.filter(row => words.every(word => row.name.toLowerCase().includes(word))); };
export function sourceState(row: SourceRow, now = new Date()): { text: string; problem?: string } {
  if (row.needsKey) return { text: 'Needs a free key' };
  if (!row.enabled) return { text: 'Off' };
  if (row.newKey) return { text: 'New key, used in the next search' };
  const checked = row.checkedAt ? ago(row.checkedAt, now) : '';
  if (paused(row, now)) return { text: `Paused until ${dayOf(row.pausedUntil!) === today(now) ? clockFormat.format(new Date(row.pausedUntil!)) : dayFormat.format(new Date(row.pausedUntil!))}`, problem: row.error ?? 'The site refused Karva, so Karva leaves it alone for now.' };
  if (row.error) return { text: `Failed ${checked}`.trim(), problem: row.error };
  // A fixed career site is often read only in part, so its number is not the number of all open jobs. A job site without a report was simply not due.
  return { text: [row.openJobs === undefined ? '' : plural(row.openJobs, row.company?.provider === 'feed' ? 'job' : 'open job'), checked].filter(Boolean).join(' · ') || (row.site ? 'On' : 'Not read yet') };
}
export function groupState(rows: SourceRow[], now = new Date()) {
  const on = rows.filter(row => row.enabled), open = on.reduce((sum, row) => sum + (row.openJobs ?? 0), 0), last = on.map(row => row.checkedAt ?? '').sort().at(-1);
  return { on: on.length, problems: on.filter(row => troubled(row, now)).length, text: [`${on.length} of ${rows.length} on`, open ? plural(open, 'job') : '', last ? `checked ${ago(last, now)}` : ''].filter(Boolean).join(' · ') };
}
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

const inCv = (keyword: KeywordCheck) => keyword.after ?? keyword.before;
/** One sentence of plain counts. It is never a score, because every hiring program counts differently. */
export function checkResult({ keywords, from }: Pick<CvCheck, 'keywords' | 'from'>) {
  if (!keywords.length) return from === 'match' ? 'The posting names no clear keywords.' : 'Karva found no skill words it knows in this posting.';
  const now = keywords.filter(inCv).length, more = now - keywords.filter(keyword => keyword.before).length, tailored = keywords.some(keyword => keyword.after !== undefined);
  return `${now} of ${plural(keywords.length, 'keyword')} ${now === 1 ? 'is' : 'are'} in your CV${tailored ? ` for this job, ${more ? `${Math.abs(more)} ${more > 0 ? 'more' : 'fewer'} than` : 'as many as'} before` : ''}.`;
}
/** Each keyword stands in one group. A word that only the new text has, and no fact proves, is never listed as a success. */
export function keywordGroups(keywords: KeywordCheck[]) {
  const sorted = [...keywords].sort((a, b) => Number(a.importance === 'nice') - Number(b.importance === 'nice'));
  const proven = ({ factIds }: KeywordCheck) => factIds.length > 0, added = (keyword: KeywordCheck) => inCv(keyword) && !keyword.before;
  const present = sorted.filter(inCv), missing = sorted.filter(keyword => !inCv(keyword)), unproven = present.filter(keyword => added(keyword) && !proven(keyword));
  return { unproven, worth: missing.filter(proven), onlyIfTrue: missing.filter(keyword => !proven(keyword)), found: present.filter(keyword => !unproven.includes(keyword)).sort((a, b) => Number(added(b)) - Number(added(a))) };
}
export const keywordChange = ({ before, after }: KeywordCheck) => after === undefined || after === before ? '' : after ? 'new' : 'removed for this job';
export function pdfPages({ cvPages, letterPages }: NonNullable<CvCheck['pdf']>) {
  const parts = [cvPages ? `CV ${plural(cvPages, 'page')}` : '', letterPages ? `letter ${plural(letterPages, 'page')}` : ''].filter(Boolean);
  return parts.length ? `Your PDF: ${parts.join(', ')}.${letterPages > 1 ? ' A letter should fit on one page, so shorten it.' : ''}` : '';
}
/** The name the server gave the file: the full one when it can be read, else the plain one. */
export function downloadName(disposition: string | null, fallback: string) {
  const full = disposition?.match(/filename\*=UTF-8''([^;\s]+)/i)?.[1], plain = disposition?.match(/filename="([^"]+)"/i)?.[1];
  try { if (full) return decodeURIComponent(full); } catch { /* the plain name follows */ }
  return plain ?? fallback;
}
