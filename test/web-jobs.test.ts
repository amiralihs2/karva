import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Fact, SearchTrack } from '../src/domain.ts';
import { defaultSettings, type Company, type DraftIssue, type JobSummary, type KeywordCheck, type SearchRun } from '../src/jobs/types.ts';
import { ago, beforeKey, checkResult, clearForm, contactDetails, dayOf, dueJobs, dueState, eventText, findSources, groupState, hasApplied, hasOldChecks, hasTyped, jobAge, keySites, keywordChange, keywordGroups, leftOut, nextDate, pdfPages, placeIssues, runNotes, runResult, scoutShares, searchJobs, searchLinks, searchSites, showForm, sourceRows, sourceState, textCheck, webUrl, type JobForms } from '../web/jobs.ts';
import { saveFile } from '../web/api.ts';
import { keySaved, keysSaved } from '../web/keys.ts';
import { afterSave } from '../web/useJobs.ts';

const now = new Date('2026-12-24T12:00:00Z');
const job = (id: string, extra: Partial<JobSummary> = {}): JobSummary => ({ id, key: id, source: 'arbeitnow', sourceId: id, url: `https://jobs.example.org/${id}`, title: 'Working Student Data', company: 'Kiesel Labs', location: 'Berlin', remote: false, foundAt: '2026-12-24T09:00:00Z', lastSeenAt: '2026-12-24T09:00:00Z', alsoOn: [], trackIds: ['a'], relevance: 50, stage: 'new', notes: '', nextAction: '', ...extra });
const match = (score: number, verdict: 'apply' | 'maybe' | 'skip') => ({ score, verdict, summary: '', stale: false, recheck: false, gaps: 0 });
const fact = (label: string, value: string, extra: Partial<Fact> = {}): Fact => ({ id: crypto.randomUUID(), label, category: 'identity', value, originalValue: value, evidence: value, evidenceValid: true, origin: 'cv', status: 'accepted', ...extra });
const track = (extra: Partial<SearchTrack> = {}): SearchTrack => ({ id: crypto.randomUUID(), title: 'Data science', titleDe: 'Datenanalyse', keywords: ['Python'], reason: 'x', evidenceFactIds: [], enabled: true, locations: ['Germany'], languages: ['German'], employmentTypes: ['Job', 'Working student'], ...extra });

test('ages are exact for times and never claim hours for a plain date', () => {
  assert.equal(ago('2026-12-24T11:59:40Z', now), 'just now');
  assert.equal(ago('2026-12-24T11:20:00Z', now), '40 min ago');
  assert.equal(ago('2026-12-24T09:00:00Z', now), '3 h ago');
  assert.equal(ago('2026-12-23T11:00:00Z', now), 'yesterday');
  assert.equal(ago('2026-12-24', now), 'today');
  assert.equal(ago('2026-12-20', now), '4 days ago');
  assert.equal(ago('2026-10-01', now), 'on 1 Oct');
  assert.equal(ago('2026-12-24T13:00:00Z', now), 'just now');
  assert.equal(ago('soon', now), '');
  assert.deepEqual([dayOf('2026-12-24'), dayOf('2026-12-24T23:30:00Z')], ['2026-12-24', '2026-12-25']);
  assert.equal(jobAge({ postedAt: 'unknown', foundAt: '2026-12-24T09:00:00Z' }, now), 'found 3 h ago');
});

test('next steps are due by the date in Germany', () => {
  assert.deepEqual(dueState('2026-12-24', now), { label: 'Due today', due: true });
  assert.equal(dueState('2026-12-23', now).due, true);
  assert.equal(dueState('2026-12-25', now).label, 'Due tomorrow');
  // 23:30 UTC is already the next day in Berlin.
  assert.equal(dueState('2026-12-25', new Date('2026-12-24T23:30:00Z')).label, 'Due today');
  assert.deepEqual(dueJobs([job('later', { nextActionAt: '2026-12-30' }), job('now', { nextActionAt: '2026-12-24' }), job('old', { nextActionAt: '2026-12-01' }), job('gone', { nextActionAt: '2026-12-01', stage: 'dismissed' }), job('no', { nextActionAt: '2026-12-24', stage: 'rejected' }), job('back', { nextActionAt: '2026-12-24', stage: 'withdrawn' })], now).map(({ id }) => id), ['old', 'now']);
});

test('closed applications have no due date and an earlier stage is not applied', () => {
  assert.equal(nextDate(job('a', { nextActionAt: '2026-12-24', stage: 'interview' })), '2026-12-24');
  for (const stage of ['rejected', 'withdrawn', 'dismissed'] as const) assert.equal(nextDate(job('a', { nextActionAt: '2026-12-24', stage })), undefined);
  assert.deepEqual((['new', 'saved', 'preparing', 'dismissed', 'applied', 'interview', 'offer', 'rejected', 'withdrawn'] as const).filter(hasApplied), ['applied', 'interview', 'offer', 'rejected', 'withdrawn']);
});

test('old checks are announced only for jobs Karva checks again', () => {
  const old = { ...match(90, 'apply'), stale: true };
  // Stale but not checked again: the posting is offline, or its track was removed.
  assert.equal(hasOldChecks([job('a'), job('b', { match: match(90, 'apply') }), job('offline', { match: old }), job('no-track', { match: old, trackIds: [] })]), false);
  assert.equal(hasOldChecks([job('offline', { match: old }), job('a', { match: { ...old, recheck: true } })]), true);
});

test('many requirements without a quote make the result uncertain', () => {
  const requirements = (count: number) => Array.from({ length: count }, () => ({ requirement: 'SQL', quote: 'SQL', importance: 'must' as const, status: 'met' as const, factIds: [], note: '' }));
  assert.equal(leftOut({ requirements: requirements(4) }), undefined);
  assert.equal(leftOut({ dropped: 0, requirements: [] }), undefined);
  assert.deepEqual(leftOut({ dropped: 1, requirements: requirements(6) }), { count: 1, uncertain: false });
  assert.deepEqual(leftOut({ dropped: 1, requirements: requirements(2) }), { count: 1, uncertain: true });
  assert.deepEqual(leftOut({ dropped: 3, requirements: requirements(11) }), { count: 3, uncertain: true });
});

test('text typed while a save runs is kept', () => {
  const sent = { notes: 'first' }, more = { value: { notes: 'first and more' } };
  assert.equal(afterSave({ value: { notes: 'first' } }, sent), undefined);
  assert.equal(afterSave(more, sent), more);
  assert.equal(afterSave(undefined, sent), undefined);
});

test('each Scout post has its own form, and only typed text counts as unsaved', () => {
  const type = (state: JobForms, description: string): JobForms => ({ ...state, forms: { ...state.forms, [state.open!]: { ...state.forms[state.open!], value: { ...state.forms[state.open!].value, description } } } });
  const post = { title: 'Student wanted', company: 'Kiesel Labs', url: 'https://posts.example.org/1', location: '' };
  let state = type(showForm({ forms: {} }), 'A long pasted posting');
  state = showForm({ forms: state.forms }, post);
  assert.equal(state.forms[state.open!].value.title, 'Student wanted');
  assert.equal(state.forms[state.open!].value.description, '');
  state = showForm({ forms: state.forms });
  assert.equal(state.forms[state.open!].value.description, 'A long pasted posting');
  assert.equal(hasTyped(state), true);
  state = clearForm(state);
  assert.equal(state.open, undefined);
  assert.equal(hasTyped(state), false);
  assert.equal(hasTyped(showForm({ forms: {} }, post)), false);
  assert.equal(hasTyped(type(showForm({ forms: {} }, post), 'x')), true);
});

test('only web links can be opened', () => {
  assert.equal(webUrl('https://jobs.example.org/1'), 'https://jobs.example.org/1');
  for (const url of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', '', undefined]) assert.equal(webUrl(url), undefined);
});

test('jobs are ranked by fit, unchecked before unsuitable, and filtered', () => {
  const jobs = [job('skip', { match: match(20, 'skip') }), job('unchecked'), job('maybe', { match: match(60, 'maybe'), trackIds: ['b'] }), job('apply', { match: match(90, 'apply') }), job('sent', { match: match(95, 'apply'), stage: 'applied' }), job('gone', { stage: 'dismissed' })];
  const ids = (options: Partial<Parameters<typeof searchJobs>[1]>) => searchJobs(jobs, { view: 'all', track: '', text: '', ...options }).map(({ id }) => id);
  assert.deepEqual(ids({}), ['sent', 'apply', 'maybe', 'unchecked', 'skip']);
  assert.deepEqual(ids({ view: 'best' }), ['apply', 'maybe']);
  assert.deepEqual(ids({ view: 'dismissed' }), ['gone']);
  assert.deepEqual(ids({ track: 'b' }), ['maybe']);
  assert.deepEqual(ids({ view: 'best', text: 'KIESEL student' }), ['apply', 'maybe']);
  assert.deepEqual(ids({ text: 'munich' }), []);
});

test('a finished search is one short sentence', () => {
  const run: SearchRun = { id: 'r', status: 'completed', trigger: 'user', step: 'write', startedAt: '', found: 1424, added: 5, matched: 6, drafted: 0, leads: 0, notes: [], sources: [{ source: 'arbeitnow', status: 'ok', fetched: 1400, kept: 20 }, { source: 'lever', status: 'ok', fetched: 24, kept: 3 }] };
  assert.equal(runResult(run), '1,424 read, 23 fit your tracks, 5 new, 6 checked');
  assert.match(runResult({ ...run, drafted: 1, leads: 1 }), /documents written for 1, 1 new company or post$/);
  assert.match(runResult({ ...run, leads: 3 }), /3 new companies and posts$/);
  const stopped = 'Your ChatGPT plan’s limit is reached for now.';
  assert.deepEqual(runNotes({ ...run, aiStopped: stopped, notes: [stopped, '18 more jobs are waiting for tomorrow.'] }), { stopped, notes: ['18 more jobs are waiting for tomorrow.'], nothingRead: false });
  const offline = { ...run, notes: ['ChatGPT is not connected, so Karva did not check the jobs.'] };
  assert.deepEqual([runNotes(offline).notes.length, runNotes(offline, false).notes.length], [1, 0]);
  assert.equal(runNotes({ ...run, sources: [], notes: ['All job sources are switched off.'] }).nothingRead, true);
});

test('no screen promises that every invention is caught', () => {
  assert.match(textCheck, /can miss things\. Read it before you approve/);
  for (const file of ['components/Documents.tsx', 'features/WritingPage.tsx']) {
    const text = readFileSync(new URL(`../web/${file}`, import.meta.url), 'utf8');
    assert.ok(text.includes('textCheck}'), file);
    assert.doesNotMatch(text, /checks every sentence|every sentence is still checked|can’t make Karva invent|using only facts/, file);
  }
});

test('the age limit says that career pages are an exception', () => {
  assert.match(readFileSync(new URL('../web/components/JobSettings.tsx', import.meta.url), 'utf8'), /key: 'maxAgeDays'.*For job sites\. Jobs on a company’s own career page stay longer/);
});

test('the theme spec and the stylesheet agree on the active navigation item', () => {
  const values = (file: string) => new Set([...readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').matchAll(/--segment-active: ([^;]+);/g)].map(([, value]) => value.toLowerCase()));
  assert.deepEqual(values('design/theme/karva-theme-spec.md'), new Set(['var(--surface)', '#2b414d']));
  assert.deepEqual(values('web/theme-tokens.css'), values('design/theme/karva-theme-spec.md'));
});

test('the texts say which profile data a web search uses', () => {
  for (const word of ['search the web', 'search tracks', 'field of study', 'skills', 'languages']) assert.ok(scoutShares.includes(word), word);
});

test('search links carry the role, place and the last day', () => {
  const links = searchLinks(track({ locations: ['Berlin'] })), linkedin = new URL(links.linkedin), agency = new URL(links.agency);
  assert.equal(linkedin.origin, 'https://www.linkedin.com');
  assert.deepEqual([linkedin.searchParams.get('keywords'), linkedin.searchParams.get('location'), linkedin.searchParams.get('f_TPR')], ['Data science', 'Berlin, Germany', 'r86400']);
  assert.deepEqual([agency.hostname, agency.searchParams.get('was'), agency.searchParams.get('wo')], ['www.arbeitsagentur.de', 'Datenanalyse', 'Berlin']);
  const student = searchLinks(track({ employmentTypes: ['Working student', 'Internship'], locations: ['Berlin', 'Munich'] }));
  assert.equal(new URL(student.linkedin).searchParams.get('keywords'), 'Data science (Werkstudent OR Praktikum)');
  assert.equal(new URL(student.linkedin).searchParams.get('location'), 'Germany');
  assert.equal(new URL(student.agency).searchParams.has('wo'), false);
});

test('every other site gets a link in its own format, and none asks for more than it can', () => {
  const links = searchLinks(track({ titleDe: '', title: 'Data & AI', locations: ['Munich'], employmentTypes: ['Working student'] }));
  assert.deepEqual(Object.keys(links).sort(), searchSites.map(site => site.id).sort());
  const indeed = new URL(links.indeed), stepstone = new URL(links.stepstone), xing = new URL(links.xing);
  assert.deepEqual([indeed.origin + indeed.pathname, ...['q', 'l', 'radius', 'fromage', 'sort'].map(key => indeed.searchParams.get(key))], ['https://de.indeed.com/jobs', 'Data & AI (Werkstudent)', 'München', '25', '1', 'date']);
  assert.deepEqual([stepstone.origin, decodeURIComponent(stepstone.pathname), stepstone.search], ['https://www.stepstone.de', '/jobs/werkstudent-data-ai/in-münchen', '?radius=30&ag=age_1']);
  assert.deepEqual([xing.origin + xing.pathname, xing.search], ['https://www.xing.com/jobs/search', '?keywords=Werkstudent+Data+%26+AI&location=M%C3%BCnchen&radius=20']);
  // Two kinds of job: neither may be hidden on sites that know no OR. No place: all of Germany.
  const wide = searchLinks(track({ title: 'Data science', titleDe: '', employmentTypes: ['Working student', 'Internship'] }));
  assert.equal(wide.stepstone, 'https://www.stepstone.de/jobs/data-science?ag=age_1');
  assert.equal(new URL(wide.indeed).searchParams.get('q'), 'Data science (Werkstudent OR Praktikum)');
  assert.equal(new URL(searchLinks(track({ titleDe: 'Werkstudent Datenanalyse', employmentTypes: ['Working student'] })).indeed).searchParams.get('q'), 'Werkstudent Datenanalyse');
  assert.deepEqual(searchSites.filter(site => !site.lastDay).map(site => site.id), ['xing']);
});

const company = (name: string, extra: Partial<Company> = {}): Company => ({ id: `id-${name}`, name, provider: 'feed', slug: name.toLowerCase(), origin: 'starter', group: 'company', enabled: true, ...extra });

test('the history of a job from a career site names the site', () => {
  const companies = [company('Beispielwerk'), company('Kiesel Labs', { provider: 'greenhouse' })], own = 'Found on the company’s career page.';
  assert.equal(eventText(own, { companyId: 'id-Beispielwerk' }, companies), 'Found on the career page of Beispielwerk.');
  assert.deepEqual([eventText(own, { companyId: 'id-Kiesel Labs' }, companies), eventText(own, {}, companies), eventText('Moved to Saved.', { companyId: 'id-Beispielwerk' }, companies)], [own, own, 'Moved to Saved.']);
});

test('sources are grouped, counted and found by name', () => {
  const companies = [company('Beispielwerk', { openJobs: 1200, checkedAt: '2026-12-24T09:00:00Z' }), company('Alt AG', { provider: 'lever', group: undefined, enabled: false, openJobs: 5 }), company('Zebra AG', { error: 'This site does not answer.', checkedAt: '2026-12-24T11:00:00Z' }),
    company('Uni Musterstadt', { group: 'research', pausedUntil: '2026-12-25T11:00:00Z' }), company('Praxis', { group: 'health', pausedUntil: '2026-12-24T15:30:00Z' }), company('Mein Fund', { provider: 'ashby', origin: 'user', group: undefined })];
  const rows = sourceRows({ settings: defaultSettings, companies, adzunaReady: true, joobleReady: false, run: { id: 'r', status: 'completed', trigger: 'user', step: 'write', startedAt: '', finishedAt: '2026-12-24T09:00:00Z', found: 0, added: 0, matched: 0, drafted: 0, leads: 0, notes: [], sources: [{ source: 'arbeitnow', status: 'failed', fetched: 0, kept: 0 }] } }, now);
  const names = (group: string) => rows.filter(row => row.group === group).map(row => row.name);
  assert.deepEqual(names('platform'), ['Arbeitnow', 'Adzuna', 'Himalayas (remote jobs)', 'Jooble']);
  assert.deepEqual(names('company'), ['Zebra AG', 'Alt AG', 'Beispielwerk']);
  assert.deepEqual([names('research'), names('health'), names('own')], [['Uni Musterstadt'], ['Praxis'], ['Mein Fund']]);
  const state = (name: string) => sourceState(rows.find(row => row.name === name)!, now);
  assert.deepEqual([state('Beispielwerk').text, state('Alt AG').text, state('Mein Fund').text, state('Jooble').text], ['1,200 jobs · 3 h ago', 'Off', 'Not read yet', 'Needs a free key']);
  assert.deepEqual([state('Zebra AG'), state('Arbeitnow').problem], [{ text: 'Failed 1 h ago', problem: 'This site does not answer.' }, 'Did not answer.']);
  assert.deepEqual([state('Uni Musterstadt').text, state('Praxis').text, state('Adzuna').text], ['Paused until 25 Dec', 'Paused until 16:30', 'On']);
  assert.deepEqual(groupState(rows.filter(row => row.group === 'company'), now), { on: 2, problems: 1, text: '2 of 3 on · 1,200 jobs · checked 1 h ago' });
  assert.deepEqual(findSources(rows, ' muster UNI ').map(row => row.name), ['Uni Musterstadt']);
  assert.equal(findSources(rows, '').length, rows.length);
});

test('keys are typed into hidden fields and are never filled in again', () => {
  const text = readFileSync(new URL('../web/components/JobSources.tsx', import.meta.url), 'utf8');
  assert.match(text, /type="password" autoComplete="off"/);
  assert.doesNotMatch(text, /snapshot\.(settings\.)?(adzunaApp|joobleKey)|localStorage|sessionStorage/);
});

test('the key links lead to the sites Karva asks', () => {
  assert.deepEqual(keySites.map(({ site, url }) => [site, url]), [['adzuna', 'https://developer.adzuna.com'], ['jooble', 'https://de.jooble.org/api/about']]);
  const jooble = keySites.find(item => item.site === 'jooble')!;
  assert.ok(readFileSync(new URL('../src/jobs/sources.ts', import.meta.url), 'utf8').includes(`${new URL(jooble.url).origin}/api/`));
  assert.match(jooble.help, /for Germany/);
});

test('an error of the old key is gone after the key was changed, until a new search says otherwise', () => {
  const run = (startedAt: string): SearchRun => ({ id: 'r', status: 'completed', trigger: 'user', step: 'write', startedAt, finishedAt: '2026-12-24T11:30:00Z', found: 0, added: 0, matched: 0, drafted: 0, leads: 0, notes: [], sources: (['adzuna', 'jooble'] as const).map(source => ({ source, status: 'failed', fetched: 0, kept: 0, error: `${source} did not accept the key.` })) });
  const state = (startedAt: string, site: string, joobleReady = true) => { const rows = sourceRows({ settings: defaultSettings, companies: [], adzunaReady: true, joobleReady, run: run(startedAt) }, now, { jooble: '2026-12-24T11:20:00Z' }); return sourceState(rows.find(row => row.id === site)!, now); };
  // The search still ran when the key was saved, so its error is about the old one.
  assert.deepEqual(state('2026-12-24T11:00:00Z', 'jooble'), { text: 'New key, used in the next search' });
  assert.equal(state('2026-12-24T11:00:00Z', 'adzuna').problem, 'adzuna did not accept the key.');
  assert.equal(state('2026-12-24T11:25:00Z', 'jooble').problem, 'jooble did not accept the key.');
  assert.equal(state('2026-12-24T11:00:00Z', 'jooble', false).text, 'Needs a free key');
  assert.deepEqual([beforeKey(undefined, 'jooble', { jooble: '2026-12-24T11:20:00Z' }), beforeKey(undefined, 'jooble', {}), beforeKey(run('2026-12-24T11:00:00Z'), 'jooble', { jooble: 'x' })], [true, false, false]);
});

test('the time of a key change outlives a reload, and nothing else is stored', () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage'), stored = new Map<string, string>();
  const use = (value: unknown) => Object.defineProperty(globalThis, 'localStorage', { value, configurable: true, writable: true });
  try {
    use({ getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); } });
    keySaved('jooble', '2026-12-24T11:20:00Z');
    assert.deepEqual([...stored], [['karva-keys-saved', '{"jooble":"2026-12-24T11:20:00Z"}']]);
    stored.set('karva-keys-saved', '{"adzuna":"2026-12-24T11:40:00Z"}');
    assert.equal(keysSaved().adzuna, '2026-12-24T11:40:00Z');
    stored.set('karva-keys-saved', 'broken');
    assert.deepEqual(keysSaved(), { jooble: '2026-12-24T11:20:00Z' });
  } finally { if (before) Object.defineProperty(globalThis, 'localStorage', before); else Reflect.deleteProperty(globalThis, 'localStorage'); }
});

test('contact data comes only from accepted identity facts', () => {
  const contact = (facts: Fact[]) => Object.fromEntries(contactDetails(facts).map(({ label, value }) => [label, value]));
  const all = { Name: 'Mina Example', 'E-mail': 'mina@example.org', Phone: '+49 170 0000000' };
  assert.deepEqual(contact([fact('Contact', 'x', { fields: [{ label: 'Name', value: 'Mina Example' }, { label: 'E-mail', value: 'mina@example.org' }, { label: 'Phone', value: '+49 170 0000000' }] })]), all);
  assert.deepEqual(contact([fact('Full name', 'Mina Example'), fact('Contact', 'mina@example.org, +49 170 0000000')]), all);
  assert.deepEqual(contact([fact('Applicant', 'Mina Example'), fact('Date of birth', '01.01.2001')]), { Name: 'Mina Example' });
  assert.deepEqual(contact([fact('Name', 'Mina Example', { status: 'excluded' }), fact('E-mail', 'mina@example.org', { status: 'pending' }), fact('Company name', 'Kiesel Labs')]), {});
});

test('issues without a visible sentence are not lost', () => {
  const issue = (where: string): DraftIssue => ({ where, quote: 'q', problem: 'p', by: 'code' });
  const placed = placeIssues([issue('letter:0'), issue('letter:9'), issue('cv:4')], ['letter:0', 'cv:4']);
  assert.equal(placed.at('letter:0').length, 1);
  assert.deepEqual(placed.elsewhere.map(({ where }) => where), ['letter:9']);
});

const keyword = (word: string, before: boolean, after?: boolean, factIds: string[] = [], importance: 'must' | 'nice' = 'must'): KeywordCheck => ({ word, importance, before, ...after === undefined ? {} : { after }, factIds });

test('the CV check starts with plain counts and never a score', () => {
  const result = (keywords: KeywordCheck[], from: 'match' | 'words' = 'match') => checkResult({ keywords, from });
  assert.equal(result([...Array.from({ length: 8 }, (_, i) => keyword(`a${i}`, true, true)), ...Array.from({ length: 3 }, (_, i) => keyword(`b${i}`, false, true, ['f'])), ...Array.from({ length: 3 }, (_, i) => keyword(`c${i}`, false, false))]), '11 of 14 keywords are in your CV for this job, 3 more than before.');
  assert.equal(result([keyword('SQL', true), keyword('Docker', false)]), '1 of 2 keywords is in your CV.');
  // One word won and one lost is no gain, and a loss is said openly.
  assert.equal(result([keyword('SQL', true, false), keyword('Docker', false, true, ['f'])]), '1 of 2 keywords is in your CV for this job, as many as before.');
  assert.equal(result([keyword('SQL', true, false), keyword('Git', true, true), keyword('R', true, true)]), '2 of 3 keywords are in your CV for this job, 1 fewer than before.');
  assert.equal(result([]), 'The posting names no clear keywords.');
  assert.match(result([], 'words'), /found no skill words it knows/);
  assert.doesNotMatch(readFileSync(new URL('../web/components/CvCheck.tsx', import.meta.url), 'utf8'), /\bATS\b|% match|percent/i);
});

test('a keyword without proof is never something to add, and new words without proof are shown', () => {
  const keywords = [keyword('Git', true, true, ['f'], 'nice'), keyword('SQL', true, true), keyword('Airflow', false, true), keyword('Docker', false, false, ['f'], 'nice'), keyword('Python', true, false, ['f']), keyword('Kafka', false, false), keyword('scikit-learn', false, true, ['f'], 'nice')];
  const groups = keywordGroups(keywords), words = Object.fromEntries(Object.entries(groups).map(([name, list]) => [name, list.map(({ word }) => word)]));
  assert.deepEqual(words, { unproven: ['Airflow'], worth: ['Python', 'Docker'], onlyIfTrue: ['Kafka'], translated: [], found: ['scikit-learn', 'SQL', 'Git'] });
  assert.equal(Object.values(groups).flat().length, keywords.length);
  assert.deepEqual(keywords.map(keywordChange), ['', '', 'new', '', 'removed for this job', '', 'new']);
  // Without a draft there is no before and after. A word of the imported CV is the user's own.
  const plain = keywordGroups([keyword('SQL', true), keyword('Docker', false, undefined, ['f'])]);
  assert.deepEqual([plain.unproven.length, plain.found.map(keywordChange), plain.worth.map(keywordChange)], [0, [''], ['']]);
});

test('a word the CV has in another language is neither missing nor counted as found', () => {
  const other = (word: string, factIds: string[] = [], after?: boolean, before = false) => ({ ...keyword(word, before, after, factIds), translated: true });
  const names = (keywords: KeywordCheck[]) => Object.fromEntries(Object.entries(keywordGroups(keywords)).filter(([, list]) => list.length).map(([name, list]) => [name, list.map(({ word }) => word)]));
  const keywords = [keyword('SQL', true), other('Datenanalyse', ['f']), other('Deutsch'), keyword('Docker', false, undefined, ['f'])];
  assert.deepEqual(names(keywords), { worth: ['Docker'], translated: ['Datenanalyse', 'Deutsch'], found: ['SQL'] });
  assert.equal(checkResult({ keywords, from: 'match' }), '1 of 4 keywords is in your CV. 2 others are there in another language.');
  assert.equal(checkResult({ keywords: [other('Deutsch', [], false), keyword('SQL', false, true, ['f'])], from: 'match' }), '1 of 2 keywords is in your CV for this job, 1 more than before. 1 other is there in another language.');
  // The word itself counts as soon as the text for this job has it, and never twice.
  const written = [other('Datenanalyse', ['f'], true)];
  assert.deepEqual([names(written), checkResult({ keywords: written, from: 'match' })], [{ found: ['Datenanalyse'] }, '1 of 1 keyword is in your CV for this job, 1 more than before.']);
});

test('the pages of the PDF are named, and a long letter is said', () => {
  assert.equal(pdfPages({ cvPages: 2, letterPages: 1 }), 'Your PDF: CV 2 pages, letter 1 page.');
  assert.match(pdfPages({ cvPages: 1, letterPages: 2 }), /CV 1 page, letter 2 pages\. A letter should fit on one page/);
  assert.deepEqual([pdfPages({ cvPages: 2, letterPages: 0 }), pdfPages({ cvPages: 0, letterPages: 0 })], ['Your PDF: CV 2 pages.', '']);
});

test('a PDF is saved with a normal link to the server, after the page knows that it is ready', async t => {
  const links: { href?: string; download?: string; clicked?: boolean }[] = [], asked: string[] = [];
  const answer = (reply: () => Response) => t.mock.method(globalThis, 'fetch', async (path: string) => { asked.push(path); return reply(); });
  const page = globalThis as { document?: unknown };
  page.document = { createElement: () => { const link: (typeof links)[number] = {}; links.push(link); return Object.assign(link, { click() { link.clicked = true; }, remove() {} }); }, body: { append() {} } };
  t.after(() => { delete page.document; });
  answer(() => Response.json({ error: 'Word is not ready.' }, { status: 409 }));
  await assert.rejects(saveFile('/drafts/a/cv.pdf'), /Word is not ready/);
  answer(() => new Response('oops', { status: 500 }));
  await assert.rejects(saveFile('/drafts/a/cv.pdf'), /could not be made/);
  answer(() => { throw new TypeError('offline'); });
  await assert.rejects(saveFile('/drafts/a/cv.pdf'), /does not answer/);
  assert.equal(links.length, 0);
  answer(() => new Response('%PDF-1.7'));
  await saveFile('/drafts/a/cv.pdf');
  assert.deepEqual(links.map(({ href, download, clicked }) => [href, download, clicked]), [[asked.at(-1), '', true]]);
  assert.equal(asked.at(-1), '/api/drafts/a/cv.pdf');
});

test('the Mac window saves a file made by the page instead of opening it', () => {
  const policy = /decidePolicyFor action:[\s\S]*?\n  }\n/.exec(readFileSync(new URL('../macos/KarvaLauncher.swift', import.meta.url), 'utf8'))![0];
  assert.match(policy, /"blob"[^\n]*shouldPerformDownload \? \.download : \.allow/);
  assert.doesNotMatch(policy.slice(0, policy.indexOf('shouldPerformDownload')), /decisionHandler\(\.allow\)/);
});
