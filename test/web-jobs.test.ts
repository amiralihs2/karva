import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Fact, SearchTrack } from '../src/domain.ts';
import type { DraftIssue, JobSummary, SearchRun } from '../src/jobs/types.ts';
import { ago, clearForm, contactDetails, dayOf, dueJobs, dueState, hasApplied, hasOldChecks, hasTyped, jobAge, leftOut, nextDate, placeIssues, runNotes, runResult, scoutShares, searchJobs, searchLinks, showForm, textCheck, webUrl, type JobForms } from '../web/jobs.ts';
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
