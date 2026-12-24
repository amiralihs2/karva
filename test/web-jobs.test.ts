import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Fact, SearchTrack } from '../src/domain.ts';
import type { DraftIssue, JobSummary, SearchRun } from '../src/jobs/types.ts';
import { ago, contactDetails, dueJobs, dueState, jobAge, placeIssues, runResult, searchJobs, searchLinks, webUrl } from '../web/jobs.ts';

const now = new Date('2026-12-24T12:00:00Z');
const job = (id: string, extra: Partial<JobSummary> = {}): JobSummary => ({ id, key: id, source: 'arbeitnow', sourceId: id, url: `https://jobs.example.org/${id}`, title: 'Working Student Data', company: 'Kiesel Labs', location: 'Berlin', remote: false, foundAt: '2026-12-24T09:00:00Z', lastSeenAt: '2026-12-24T09:00:00Z', alsoOn: [], trackIds: ['a'], relevance: 50, stage: 'new', notes: '', nextAction: '', ...extra });
const match = (score: number, verdict: 'apply' | 'maybe' | 'skip') => ({ score, verdict, summary: '', stale: false, gaps: 0 });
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
  assert.equal(jobAge({ postedAt: 'unknown', foundAt: '2026-12-24T09:00:00Z' }, now), 'found 3 h ago');
});

test('next steps are due by the date in Germany', () => {
  assert.deepEqual(dueState('2026-12-24', now), { label: 'Due today', due: true });
  assert.equal(dueState('2026-12-23', now).due, true);
  assert.equal(dueState('2026-12-25', now).label, 'Due tomorrow');
  // 23:30 UTC is already the next day in Berlin.
  assert.equal(dueState('2026-12-25', new Date('2026-12-24T23:30:00Z')).label, 'Due today');
  assert.deepEqual(dueJobs([job('later', { nextActionAt: '2026-12-30' }), job('now', { nextActionAt: '2026-12-24' }), job('old', { nextActionAt: '2026-12-01' }), job('gone', { nextActionAt: '2026-12-01', stage: 'dismissed' })], now).map(({ id }) => id), ['old', 'now']);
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
  assert.match(runResult({ ...run, drafted: 1, leads: 1 }), /documents written for 1, 1 new lead$/);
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
