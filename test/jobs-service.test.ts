import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createAsk, type Ask, type AskOptions } from '../src/ai.ts';
import type { Profile } from '../src/domain.ts';
import { readCv } from '../src/documents.ts';
import { cvParagraphs } from '../src/jobs/docx.ts';
import { type Feed, FeedRefused, type FeedReader } from '../src/jobs/feeds/types.ts';
import { fakeWord } from './fake-word.ts';
import { attachment, JobService, keptFindings, loadSourceKeys, senderDetails } from '../src/jobs/service.ts';
import { JobStore } from '../src/jobs/store.ts';
import type { Company, Draft, Job, JobDetail, JobsSnapshot, Lead, WritingPrompt } from '../src/jobs/types.ts';
import { createWorkspaceApp } from '../src/server.ts';
import { CredentialStore, issuer, loadCredentials } from '../src/siwc.ts';
import { clearStaleLock, withCredentialLock, writeJson } from '../src/storage.ts';
import type { Updater } from '../src/update.ts';
import { WorkspaceDatabase } from '../src/database.ts';
import { WorkspaceService } from '../src/workspace.ts';

const fact = (label: string, category: Profile['facts'][number]['category'], value: string): Profile['facts'][number] => ({ id: randomUUID(), label, category, value, originalValue: value, evidence: value, evidenceValid: true, origin: 'cv', status: 'accepted' });
const posting = (slug: string, title: string, more: object = {}) => ({
  slug, title, company_name: 'Muster Daten GmbH', location: 'Berlin', remote: false, url: `https://jobs.example.org/${slug}`, created_at: Math.floor(Date.now() / 1000) - 3600,
  description: `<p>We look for a working student data engineering. You know Python and you write SQL queries. You are enrolled at a university. Data engineering with Python and SQL is your daily work.</p>`, ...more,
});
type Reply = (options: AskOptions<any>) => unknown;
const requirement = (quote: string, factIds: string[]) => ({ requirement: quote, quote, importance: 'must', status: 'met', factIds, note: 'Shown in the profile.' });

/** A workspace of an invented student, a fake job site and a fake ChatGPT that answers by the shape that is asked for. */
async function setup(t: TestContext, options: { connected?: boolean; accepted?: boolean; reply?: Reply; jobs?: object[]; automatic?: boolean; models?: string[]; feeds?: { list: Feed[]; read: FeedReader }; env?: object } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'karva-jobs-test-'));
  if (options.connected !== false) await writeJson('credentials.json', { issuer, subject: 'jobs-test', client_id: 'test-client', ext_agent_host_id: 'urn:uuid:test', id_token: 'test-only', access_token: 'test-only', refresh_token: 'test-only', token_type: 'Bearer', scopes: ['chatgpt.tokens.use.direct'], expires_at: Date.now() + 3_600_000, model: 'test-model' }, dir);
  const catalog = async () => { lists.count++; if (!lists.names) throw new Error('offline'); return lists.names.map(name => ({ slug: name.toLowerCase().replaceAll(' ', '-'), display_name: name, visibility: 'list' })); };
  const lists: { count: number; names?: string[] } = { count: 0, names: options.models ?? ['Test Model'] }, used: string[] = [];
  const workspace = new WorkspaceService(dir, undefined, catalog);
  const buffer = await readFile(new URL('./fixtures/sample-cv.docx', import.meta.url));
  const document = await readCv(buffer, 'sample.docx');
  workspace.database.addDocument(document, buffer);
  const skills = fact('Skills', 'skill', 'Python, SQL, data analysis');
  const facts = [fact('Name', 'identity', 'Lena Winter'), fact('Email', 'identity', 'lena.winter@example.org'), fact('Education', 'education', 'M.Sc. Computer Science 2024–Present'), skills];
  const profile: Profile = { id: randomUUID(), documentId: document.id, revision: 0, facts, questions: [], createdAt: new Date().toISOString(),
    tracks: [{ id: randomUUID(), title: 'Data engineering', titleDe: 'Werkstudent Data Engineering', keywords: ['data engineering', 'python', 'sql'], reason: 'Python and SQL.', evidenceFactIds: [], enabled: true, approved: true, locations: ['Germany'], languages: ['English', 'German'], employmentTypes: ['Working student', 'Internship'] }] };
  workspace.database.saveDraft(profile);
  if (options.accepted !== false) workspace.database.acceptDraft(profile.id, 0);
  const clock = { now: new Date() }, site = { jobs: options.jobs ?? [posting('one', 'Working Student Data Engineering (m/f/d)')], requests: 0, down: false }, asked: string[] = [], jooble: string[] = [];
  const answers: Record<string, Reply> = {
    match: ({ prompt }) => ({ matches: (JSON.parse(prompt).postings as { jobId: string }[]).map(({ jobId }) => ({ jobId, summary: 'A good fit.', requirements: ['You know Python', 'write SQL queries', 'enrolled at a university'].map(quote => requirement(quote, [skills.id])), blockers: [], postingLanguage: 'English', keywords: [{ word: 'Python', importance: 'must' }, { word: 'SQL', importance: 'must' }, { word: 'Data engineering', importance: 'must' }, { word: 'Kafka', importance: 'must' }] })) }),
    write: () => ({ cvEdits: [{ paragraph: 6, action: 'rewrite', text: 'SQL, Python, data analysis', factIds: [skills.id], reason: 'The posting asks for SQL first.' }],
      letter: { subject: 'Application as Working Student Data Engineering', greeting: 'Dear Hiring Team,', closing: 'Kind regards',
        paragraphs: [{ text: 'I would like to join your data team.', factIds: [], postingQuote: 'You know Python' }, { text: 'In my studies I work with Python and SQL.', factIds: [skills.id], postingQuote: 'write SQL queries' }] }, missing: [] }),
    check: () => ({ issues: [] }), scout: () => ({ companies: [], posts: [] }),
  };
  const shapes: [string, unknown][] = [['match', answers.match({ prompt: '{"postings":[]}' } as AskOptions<any>)], ['write', answers.write({} as AskOptions<any>)], ['check', { issues: [] }]];
  const ask = (async (request: AskOptions<any>) => {
    const kind = request.webSearch ? 'scout' : shapes.find(([, example]) => request.schema.safeParse(example).success)?.[0] ?? 'unknown';
    asked.push(kind);
    const value = await options.reply?.(Object.assign(request, { kind })) ?? answers[kind](request);
    return { value: request.schema.parse(value), sources: [] };
  }) as Ask;
  const transport = (async (input: string | URL, init?: RequestInit) => {
    site.requests++;
    if (site.down) throw new Error('offline');
    const url = String(input);
    if (url.startsWith('https://www.arbeitnow.com/')) return Response.json({ data: site.jobs, links: {} });
    if (url.startsWith('https://de.jooble.org/api/')) { jooble.push(String(init?.body)); return Response.json({ jobs: [{ id: 5, title: 'Working Student Data Engineering', company: 'Jooble Muster GmbH', location: 'Berlin', link: 'https://de.jooble.org/desc/5', snippet: 'Python and SQL', updated: clock.now.toISOString() }] }); }
    if (url.includes('greenhouse.io') && url.includes('beispielwerk')) return Response.json({ jobs: [], name: 'Beispielwerk' });
    return new Response('', { status: 404 });
  }) as typeof fetch;
  // Remembers which model and thinking level every request really went to.
  const make = (service: WorkspaceService) => new JobService(service, { ask: (model, thinking) => (request => { used.push(`${request.webSearch ? 'scout' : request.system.includes('You check an adapted CV') ? 'check' : request.system.includes('You adapt one applicant') ? 'write' : 'match'} ${model} ${thinking}`); return ask(request); }) as Ask, fetch: transport, now: () => new Date(clock.now), feeds: { list: options.feeds?.list ?? [], readers: options.feeds ? { successfactors: options.feeds.read } : {} }, pdf: { installed: () => false }, ...options.env });
  const jobs = make(workspace);
  jobs.updateSettings({ automatic: !!options.automatic, sources: { companies: false, himalayas: false, adzuna: false } });
  t.after(async () => { await jobs.close(); await workspace.close().catch(() => {}); await rm(dir, { recursive: true, force: true }); });
  const search = async (trigger?: 'user' | 'schedule') => { await jobs.startSearch(trigger); await jobs.settled(); return jobs.snapshot(); };
  return { dir, workspace, jobs, make, clock, site, asked, search, skills, profile, lists, used, catalog, jooble };
}
/** Waits until the fake ChatGPT was reached. */
const until = async (ready: () => boolean) => { for (let attempt = 0; !ready(); attempt++) { if (attempt > 500) throw new Error('This never happened.'); await new Promise(done => setTimeout(done, 5)); } };
/** An answer that never comes and ignores being cancelled, the worst case for quitting and updating. */
const hang = () => new Promise<never>(() => {});

test('a search finds, compares and prepares jobs, and a later one keeps what the user did', async t => {
  const { jobs, search, asked, clock, site } = await setup(t, { jobs: [posting('one', 'Working Student Data Engineering (m/f/d)'), posting('two', 'Werkstudent Data Engineering', { location: 'Hamburg' }), posting('three', 'Head of Sales', { description: '<p>You lead our sales team and visit customers every week.</p>' })] });
  const first = await search();
  assert.deepEqual([first.run?.status, first.run?.error, first.run?.found, first.run?.added, first.run?.matched, first.run?.drafted, first.run?.sources[0].kept], ['completed', undefined, 3, 2, 2, 2, 2]);
  assert.deepEqual(first.jobs.map(job => [job.stage, job.match?.verdict, job.match?.stale, job.draft?.approved]), [['new', 'apply', false, false], ['new', 'apply', false, false]]);
  assert.deepEqual(first.usedToday, { matches: 2, drafts: 2 });
  assert.equal('description' in first.jobs[0], false);
  assert.equal(asked.filter(kind => kind === 'match').length, 1);
  jobs.updateJob(first.jobs[0].id, { stage: 'saved', notes: 'Ask Tom about this team', nextAction: 'Call', nextActionAt: '2030-01-31' });
  jobs.updateJob(first.jobs[1].id, { stage: 'dismissed' });
  clock.now = new Date(clock.now.getTime() + 1000); asked.length = 0;
  // The site changed an address and the text; a compared posting keeps the text it was compared with.
  site.jobs[0] = { ...site.jobs[0], url: 'https://jobs.example.org/moved', description: 'x '.repeat(100) };
  const second = await search();
  assert.deepEqual([second.run?.added, asked], [0, []]);
  const kept = jobs.detail(first.jobs[0].id).job;
  assert.deepEqual([kept.stage, kept.notes, kept.nextActionAt, kept.lastSeenAt, kept.url], ['saved', 'Ask Tom about this team', '2030-01-31', clock.now.toISOString(), 'https://jobs.example.org/moved']);
  assert.match(kept.description, /SQL queries/);
  assert.deepEqual(kept.history.map(entry => entry.message), ['Found on Arbeitnow.', 'Karva wrote a CV and cover letter for you to check.', 'Moved to Saved.']);
  assert.equal(second.jobs[1].stage, 'dismissed');
  assert.equal(jobs.updateJob(kept.id, { nextActionAt: '' }).nextActionAt, undefined);
  assert.throws(() => jobs.updateJob(kept.id, { nextActionAt: '2030-02-31' }));
});
test('the same job from another source or pasted by hand is one job', async t => {
  const { jobs, search } = await setup(t);
  await search();
  const pasted = jobs.addJob({ title: 'Working Student Data Engineering', company: 'Muster Daten', location: 'Berlin', url: 'https://www.linkedin.com/jobs/view/1', description: 'You know Python. '.repeat(10) });
  assert.deepEqual([jobs.snapshot().jobs.length, pasted.stage, pasted.alsoOn], [1, 'saved', [{ source: 'LinkedIn', url: 'https://www.linkedin.com/jobs/view/1' }]]);
  const own = jobs.addJob({ title: 'Data intern', company: 'Beispiel AG', location: '', url: '', description: 'We need help with SQL reports. '.repeat(5) });
  assert.deepEqual([own.stage, own.source, own.history[0].message], ['saved', 'Added by you', 'You added this job.']);
  for (const bad of [{ url: 'javascript:alert(1)' }, { url: 'file:///etc/hosts' }, { description: 'too short' }]) assert.throws(() => jobs.addJob({ title: 'a', company: 'b', location: '', url: '', description: 'c'.repeat(90), ...bad }));
});
test('daily limits hold, the best jobs go first and the rest waits', async t => {
  const { jobs, search, clock, asked } = await setup(t, { jobs: Array.from({ length: 7 }, (_, index) => posting(`job-${index}`, `Working Student Data Engineering ${String.fromCharCode(65 + index)}`, { company_name: `Muster ${index} GmbH` })) });
  jobs.updateSettings({ matchesPerDay: 5, draftsPerDay: 1, scoutDaily: false });
  const first = await search();
  assert.deepEqual([first.run?.matched, first.run?.drafted, first.usedToday], [5, 1, { matches: 5, drafts: 1 }]);
  assert.match(first.run!.notes.join(' '), /limit of 5 checks is used\. 2 more jobs are waiting/);
  // Switched off means off, also for a search the user started: skills must not go into a web search.
  assert.equal(asked.includes('scout'), false);
  assert.equal((await search()).run?.matched, 0);
  clock.now = new Date(clock.now.getTime() + 26 * 3_600_000);
  const next = await search('schedule');
  assert.deepEqual([next.run?.matched, next.run?.drafted], [2, 1]);
  jobs.updateSettings({ scoutDaily: true });
  await search(); await search();
  assert.equal(asked.filter(kind => kind === 'scout').length, 1);
});
test('without ChatGPT jobs are still collected; without a profile the reason is explained', async t => {
  const offline = await setup(t, { connected: false });
  const result = await offline.search();
  assert.deepEqual([result.run?.status, result.run?.added, result.run?.matched, result.blocked, offline.asked.length], ['completed', 1, 0, undefined, 0]);
  assert.match(result.run!.notes[0], /not connected/);
  await assert.rejects(() => offline.jobs.requestMatch(result.jobs[0].id), /Connect ChatGPT/);
  const fresh = await setup(t, { accepted: false });
  assert.match(fresh.jobs.snapshot().blocked!, /Accept your profile/);
  await assert.rejects(() => fresh.jobs.startSearch(), /Accept your profile/);
});
test('a reached plan limit ends the AI part without failing the search or using up the day', async t => {
  const { jobs, search, asked } = await setup(t, { reply: request => { if ((request as { kind?: string }).kind === 'match') throw new Error('ChatGPT inference failed (HTTP 429). secret body'); } });
  const result = await search();
  assert.deepEqual([result.run?.status, result.run?.added, result.usedToday, result.jobs[0].matchError, asked], ['completed', 1, { matches: 0, drafts: 0 }, undefined, ['scout', 'match']]);
  assert.match(result.run!.notes[0], /limit is reached/);
  await jobs.requestMatch(result.jobs[0].id); await jobs.settled();
  assert.match(jobs.snapshot().jobs[0].matchError!, /limit is reached/);
  assert.doesNotMatch(JSON.stringify(jobs.snapshot()), /secret body/);
});
test('a failed comparison is reported on the job, and no source answering fails the search', async t => {
  const { search, site } = await setup(t, { reply: request => { if ((request as { kind?: string }).kind === 'match') throw new Error('private diagnostic'); } });
  const result = await search();
  assert.deepEqual([result.run?.status, result.run?.matched, result.jobs[0].matchError], ['completed', 0, 'ChatGPT did not return a complete answer. Try again.']);
  site.down = true;
  const offline = await search();
  assert.deepEqual([offline.run?.status, offline.run?.error, offline.jobs.length], ['failed', 'No job source answered. Check your internet connection and try again.', 1]);
});
test('one search at a time; it can be cancelled, and only a scheduled one gives way to other work', async t => {
  const { jobs, workspace, asked, dir } = await setup(t, { reply: hang });
  await jobs.startSearch();
  await assert.rejects(() => jobs.startSearch(), /already searching/);
  await until(() => asked.length > 0);
  const cv = await readFile(new URL('./fixtures/sample-cv.docx', import.meta.url));
  await assert.rejects(() => workspace.importCv(cv, 'new.docx'), /working on your jobs/);
  await assert.rejects(() => workspace.disconnect(), /working on your jobs/);
  jobs.cancelSearch(); await jobs.settled();
  assert.equal(jobs.snapshot().run?.status, 'cancelled');
  assert.equal(jobs.snapshot().jobs.length, 1);
  asked.length = 0;
  await jobs.startSearch('schedule'); await until(() => asked.length > 0);
  await workspace.importCv(cv, 'new.docx');
  assert.equal(jobs.snapshot().run?.status, 'cancelled');
  assert.ok(dir);
});
test('an update stops a scheduled search, waits for work the user started and keeps new work out', async t => {
  const { dir, workspace, jobs, asked } = await setup(t, { reply: hang });
  const updates = { installing: false, installed: 0, snapshot: () => ({ state: 'available', changes: [] }), install() { this.installed++; this.installing = true; }, stop: async () => {} };
  const app = await createWorkspaceApp({ dir, service: workspace, jobs: () => jobs, updater: () => updates as unknown as Updater });
  try {
    const cookie = (await fetch(app.launchUrl, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0];
    const post = async (path: string, body: object = {}) => (await fetch(`${app.origin}/api${path}`, { method: 'POST', headers: { cookie, origin: app.origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })).status;
    const commit = 'a'.repeat(40);
    assert.equal(await post('/jobs/search'), 202); await until(() => asked.length === 1);
    assert.deepEqual([await post('/update/install', { commit }), updates.installed], [409, 0]);
    assert.equal(await post('/jobs/search/cancel'), 202); await jobs.settled();
    await jobs.startSearch('schedule'); await until(() => asked.length === 2);
    assert.deepEqual([await post('/update/install', { commit }), updates.installed, jobs.snapshot().run?.status], [202, 1, 'cancelled']);
    assert.equal(await post('/jobs/search'), 409);
    await assert.rejects(() => jobs.startSearch('schedule'), /updating/);
    assert.equal((await fetch(`${app.origin}/api/jobs`, { headers: { cookie } })).status, 200);
  } finally { await app.close(); }
});
test('the schedule catches up when a search is due and stays quiet otherwise', async t => {
  const { jobs, clock, site, workspace } = await setup(t);
  await jobs.tick(); assert.equal(site.requests, 0);
  jobs.updateSettings({ automatic: true });
  assert.equal(jobs.snapshot().nextSearchAt, undefined);
  jobs.start(); clock.now = new Date(clock.now.getTime() + 30_000);
  assert.equal(jobs.snapshot().nextSearchAt, clock.now.toISOString());
  jobs.updating = () => true; await jobs.tick(); assert.equal(site.requests, 0);
  jobs.updating = () => false; await jobs.tick(); await jobs.settled();
  assert.deepEqual([jobs.snapshot().run?.trigger, jobs.snapshot().run?.status, site.requests], ['schedule', 'completed', 1]);
  clock.now = new Date(clock.now.getTime() + 59 * 60_000); await jobs.tick(); assert.equal(site.requests, 1);
  // The computer slept for a night: one search catches up.
  clock.now = new Date(clock.now.getTime() + 9 * 3_600_000); await jobs.tick(); await jobs.tick(); await jobs.settled(); assert.equal(site.requests, 2);
  assert.equal(workspace.analysing, false);
});
test('documents: only editable CV paragraphs change, approval freezes a version and applying marks it submitted', async t => {
  const { jobs, search, skills } = await setup(t);
  jobs.updateSettings({ draftsPerDay: 0 });
  const { id } = (await search()).jobs[0];
  const custom = jobs.addPrompt({ kind: 'letter', name: 'Short', text: 'Write a very short and friendly letter.' });
  await jobs.requestDraft(id, { letterPromptId: custom.id });
  assert.deepEqual([jobs.snapshot().working, jobs.detail(id).job.stage], [{ [id]: 'writing' }, 'preparing']);
  await assert.rejects(() => jobs.requestDraft(id, {}), /already working/);
  await jobs.settled();
  assert.deepEqual(jobs.snapshot().working, {});
  const draft = jobs.detail(id).draft!;
  assert.deepEqual([draft.revision, draft.language, draft.prompts.letter.name, draft.cvEdits[0].original], [0, 'English', 'Short', 'Python, SQL, data analysis']);
  await assert.rejects(() => jobs.download(draft.id, 'cv'), /approve/);
  const letter = { subject: draft.letter.subject, greeting: draft.letter.greeting, closing: draft.letter.closing, paragraphs: draft.letter.paragraphs.map(paragraph => paragraph.text) };
  const change = (cvEdits: object[], revision = 0, target = draft.id) => jobs.updateDraft(target, { revision, cvEdits, letter });
  await assert.rejects(() => change([], 5), /changed in the meantime/);
  await assert.rejects(() => change([{ paragraph: 0, action: 'rewrite', text: 'Dr. Lena Winter' }]), /cannot be changed/);
  await assert.rejects(() => change([{ paragraph: 99, action: 'remove', text: '' }]), /cannot be changed/);
  const edited = await change([{ paragraph: 6, action: 'rewrite', text: 'Python and SQL' }]);
  assert.deepEqual([edited.id, edited.revision, edited.cvEdits], [draft.id, 1, [{ paragraph: 6, action: 'rewrite', text: 'Python and SQL', factIds: [skills.id], reason: 'Changed by you', original: 'Python, SQL, data analysis' }]]);
  assert.deepEqual(edited.letter, draft.letter);
  const approved = jobs.approveDraft(draft.id, { revision: 1 });
  assert.ok(approved.approvedAt);
  const cv = await jobs.download(draft.id, 'cv');
  assert.equal(cv.disposition, `attachment; filename="Lena Winter - Muster Daten GmbH - CV.docx"; filename*=UTF-8''Lena%20Winter%20-%20Muster%20Daten%20GmbH%20-%20CV.docx`);
  assert.equal((await cvParagraphs(cv.file))[6].text, 'Python and SQL');
  const sheet = await cvParagraphs((await jobs.download(draft.id, 'letter')).file);
  assert.ok(sheet.some(paragraph => paragraph.text.includes('lena.winter@example.org')));
  // Editing an approved version starts a new one; the old tab cannot touch either.
  const next = await change([{ paragraph: 6, action: 'keep', text: '' }], 1);
  assert.notEqual(next.id, draft.id);
  assert.deepEqual([next.revision, next.cvEdits, next.approvedAt], [0, [], undefined]);
  await assert.rejects(() => change([], 1), /changed in the meantime/);
  assert.deepEqual(jobs.draft(draft.id), approved);
  assert.ok(jobs.updateJob(id, { stage: 'applied' }).appliedAt);
  const detail = jobs.detail(id);
  assert.deepEqual(detail.draftVersions.map(version => [version.id, version.approved, version.submitted]), [[next.id, false, false], [draft.id, true, true]]);
  assert.throws(() => jobs.store.saveDraft({ ...jobs.draft(draft.id), missing: ['changed'] }), /cannot change/);
  assert.throws(() => jobs.store.saveDraft({ ...jobs.draft(draft.id), submittedAt: '2030-01-01' }), /cannot change/);
  const { appliedAt } = detail.job;
  jobs.updateJob(id, { stage: 'interview' });
  assert.equal(jobs.updateJob(id, { stage: 'applied' }).appliedAt, appliedAt);
});
test('a failed draft is explained in the history and shows nothing private', async t => {
  const { jobs, search } = await setup(t, { reply: request => { if ((request as { kind?: string }).kind === 'write') throw new Error('private diagnostic with CV text'); } });
  const { id } = (await search()).jobs[0];
  assert.equal(jobs.snapshot().run?.status, 'completed');
  await jobs.requestDraft(id, {}); await jobs.settled();
  const { job, draft } = jobs.detail(id);
  assert.equal(draft, undefined);
  assert.match(job.history.at(-1)!.message, /could not be written\. ChatGPT did not return a complete answer/);
  assert.doesNotMatch(JSON.stringify(job), /private diagnostic/);
});
test('findings of the checker stay only while their words are still in the text', () => {
  const letter = { subject: 'Application', greeting: 'Hello', closing: 'Bye', paragraphs: [{ text: 'I led ten people.', factIds: [], postingQuote: '' }] };
  const finding = (where: string, quote: string, by: 'checker' | 'code' = 'checker') => ({ where, quote, problem: 'No proof.', by });
  assert.deepEqual(keptFindings([finding('letter:1', 'led ten people'), finding('letter:0', 'I speak Dutch'), finding('letter:0', 'led', 'code'), finding('cv:4', 'expert')], [], letter), [finding('letter:0', 'led ten people')]);
});
test('names and contact details come from identity facts; file names are safe everywhere', () => {
  assert.deepEqual(senderDetails([fact('Name', 'identity', 'Lena Winter'), fact('Nationality', 'identity', 'Austrian'), fact('Phone', 'identity', '+49 30 1234567'), fact('Skills', 'skill', 'SQL')]), { name: 'Lena Winter', contact: ['+49 30 1234567'] });
  const header = attachment(['Jörg "Jo" Weiß', 'A/B\r\nSet-Cookie: x', 'Anschreiben']);
  assert.match(header, /^attachment; filename="Joerg Jo Weiss - A B Set-Cookie x - Anschreiben\.docx"; filename\*=UTF-8''J%C3%B6rg%20Jo%20Wei%C3%9F%20-%20A%20B%20Set-Cookie%20x%20-%20Anschreiben\.docx$/);
  assert.match(attachment(['لنا', 'مثال', 'CV']), /filename="CV\.docx"/);
});
test('saved work survives a restart, an interrupted search is marked and old untouched postings are dropped', async t => {
  const { dir, jobs, workspace, make, search } = await setup(t, { jobs: [posting('one', 'Working Student Data Engineering'), posting('two', 'Werkstudent Data Engineering', { location: 'Hamburg' })] });
  jobs.updateSettings({ draftsPerDay: 0 });
  const { jobs: [kept, dropped], companies } = await search();
  jobs.updateJob(kept.id, { stage: 'saved' });
  assert.ok(companies.length);
  jobs.removeCompany(companies[0].id);
  jobs.store.saveRun({ ...jobs.snapshot().run!, status: 'running' });
  jobs.store.prune(new Date(Date.now() + 61 * 86_400_000));
  await jobs.close(); await workspace.close();
  // An older Karva only knows the workspace database and must still open the file.
  new WorkspaceDatabase(dir).close();
  const reopened = new WorkspaceService(dir, undefined, async () => [{ slug: 'test-model', display_name: 'Test Model', visibility: 'list' }]), again = make(reopened);
  try {
    const snapshot = again.snapshot();
    assert.deepEqual([snapshot.jobs.map(job => job.id), snapshot.run?.status], [[kept.id], 'failed']);
    assert.equal(snapshot.jobs.some(job => job.id === dropped.id), false);
    assert.equal(snapshot.companies.length, companies.length - 1);
    // A damaged row is left out instead of locking the user out of everything else.
    reopened.database.db.prepare('INSERT INTO jobs VALUES (?, ?)').run('broken', '{"id":1}');
    assert.equal(new JobStore(reopened.database.db).jobs().length, 1);
  } finally { await again.close(); await reopened.close(); }
});
test('a job page shows the CV check, before and after the changes, also for checks without keywords', async t => {
  const { jobs, search, skills, asked } = await setup(t);
  const id = (await search()).jobs[0].id, { check, draft } = await jobs.view(id);
  assert.deepEqual(check!.keywords, [{ word: 'Python', importance: 'must', before: true, after: true, factIds: [skills.id] }, { word: 'SQL', importance: 'must', before: true, after: true, factIds: [skills.id] }, { word: 'Data engineering', importance: 'must', before: false, after: false, factIds: [] }]);
  assert.deepEqual([check!.from, check!.pdf, check!.layout.some(item => item.id === 'email')], ['match', undefined, true]);
  const { letter } = draft!;
  await jobs.updateDraft(draft!.id, { revision: 0, cvEdits: [{ paragraph: 6, action: 'remove', text: '' }], letter: { ...letter, paragraphs: letter.paragraphs.map(item => item.text) } });
  assert.deepEqual((await jobs.view(id)).check!.keywords.map(({ word, after }) => [word, after])[1], ['SQL', false]);
  // A check made before Karva collected keywords stays valid: nothing is checked again.
  const { keywords: _, ...old } = jobs.store.job(id)!.match!;
  jobs.store.saveJob({ ...jobs.store.job(id)!, match: old }); asked.length = 0;
  assert.deepEqual([jobs.snapshot().jobs[0].match!.recheck, (await search()).run?.matched, asked.includes('match')], [false, 0, false]);
  const again = (await jobs.view(id)).check!;
  assert.deepEqual([again.from, again.keywords.map(({ word }) => word)], ['words', ['Data Engineering', 'Python', 'SQL']]);
});
test('approved documents download as PDF, and the sent one stays the same', async t => {
  const word = fakeWord(), { dir, workspace, jobs, search } = await setup(t, { env: { pdf: word.options } });
  const id = (await search()).jobs[0].id, app = await createWorkspaceApp({ dir, service: workspace, jobs: () => jobs });
  try {
    const cookie = (await fetch(app.launchUrl, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0], get = (path: string) => fetch(`${app.origin}/api${path}`, { headers: { cookie } });
    const draft = jobs.detail(id).draft!, early = await get(`/drafts/${draft.id}/cv.pdf`);
    assert.deepEqual([early.status, (await early.json() as { error: string }).error, jobs.snapshot().pdfReady], [409, 'Check and approve these documents before downloading them.', true]);
    assert.equal((await fetch(`${app.origin}/api/drafts/${draft.id}/cv.pdf`)).status, 401);
    jobs.approveDraft(draft.id, { revision: 0 });
    const file = await get(`/drafts/${draft.id}/cv.pdf`), first = Buffer.from(await file.arrayBuffer());
    assert.deepEqual([file.status, file.headers.get('content-type'), file.headers.get('content-disposition')?.split(';')[1]], [200, 'application/pdf', ' filename="Lena Winter - Muster Daten GmbH - CV.pdf"']);
    assert.equal((await jobs.view(id)).check!.pdf, undefined);
    assert.equal((await get(`/drafts/${draft.id}/letter.pdf`)).status, 200);
    assert.deepEqual((await jobs.view(id)).check!.pdf, { cvPages: 2, letterPages: 2 });
    jobs.updateJob(id, { stage: 'applied' });
    // A newer version must not push out the one that was sent, and Word is not needed again for it.
    await jobs.requestDraft(id, {}); await jobs.settled();
    const next = jobs.approveDraft(jobs.detail(id).draft!.id, { revision: 0 });
    await jobs.download(next.id, 'cv', 'pdf');
    word.state.installed = false;
    assert.ok(first.equals((await jobs.download(draft.id, 'cv', 'pdf')).file));
    const absent = await get(`/drafts/${next.id}/letter.pdf`);
    assert.equal(absent.status, 409);
    assert.match((await absent.json() as { error: string }).error, /Word is not installed/);
  } finally { await app.close(); }
});
test('the job API follows the contract inside the private session', async t => {
  const { dir, workspace, jobs, site } = await setup(t);
  const app = await createWorkspaceApp({ dir, service: workspace, jobs: () => jobs });
  try {
    assert.equal((await fetch(`${app.origin}/api/jobs`)).status, 401);
    const cookie = (await fetch(app.launchUrl, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0];
    const request = (path: string, method = 'GET', body?: unknown, origin = app.origin) => fetch(`${app.origin}/api${path}`, { method, headers: { cookie, origin, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const read = async <T>(response: Promise<Response>, status = 200) => { const result = await response; assert.equal(result.status, status); return await result.json() as T; };
    assert.equal((await request('/jobs/search', 'POST', {}, 'https://example.org')).status, 403);
    assert.equal(site.requests, 0);
    await read(request('/jobs/search', 'POST', {}), 202); await jobs.settled();
    const snapshot = await read<JobsSnapshot>(request('/jobs'));
    assert.deepEqual([snapshot.run?.status, snapshot.jobs.length, snapshot.adzunaReady], ['completed', 1, false]);
    assert.equal(snapshot.pdfReady, false);
    const [job] = snapshot.jobs;
    const detail = await read<JobDetail>(request(`/jobs/${job.id}`));
    assert.equal(detail.check?.keywords[0].word, 'Python');
    assert.equal(Object.values(detail.facts).some(item => item.label === 'Skills'), true);
    await read(request(`/jobs/${randomUUID()}`), 404); await read(request('/jobs/..%2f'), 404);
    assert.equal((await read<Job>(request(`/jobs/${job.id}`, 'PATCH', { stage: 'saved' }))).stage, 'saved');
    await read(request(`/jobs/${job.id}`, 'PATCH', { stage: 'hired' }), 400);
    await read(request(`/jobs/${job.id}/match`, 'POST', {}), 202);
    await jobs.settled();
    const draft = detail.draft!;
    assert.equal((await request(`/drafts/${draft.id}/cv.docx`)).status, 409);
    await read(request(`/drafts/${draft.id}/approve`, 'POST', { revision: 7 }), 409);
    assert.ok((await read<Draft>(request(`/drafts/${draft.id}/approve`, 'POST', { revision: 0 }))).approvedAt);
    const file = await request(`/drafts/${draft.id}/letter.docx`);
    assert.deepEqual([file.status, file.headers.get('content-type')], [200, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']);
    assert.match(file.headers.get('content-disposition')!, /Cover letter\.docx/);
    assert.equal(Buffer.from(await file.arrayBuffer()).subarray(0, 2).toString(), 'PK');
    await read(request(`/jobs/${job.id}/draft`, 'POST', { language: 'German' }), 202); await jobs.settled();
    assert.equal(jobs.detail(job.id).draft?.language, 'German');
    assert.deepEqual((await read<JobsSnapshot['settings']>(request('/jobs/settings', 'PATCH', { matchesPerDay: 10 }))).sources, snapshot.settings.sources);
    await read(request('/jobs/settings', 'PATCH', { matchesPerDay: 1000 }), 400);
    const company = await read<Company>(request('/companies', 'POST', { url: 'https://boards.greenhouse.io/beispielwerk' }), 201);
    assert.deepEqual([company.provider, company.slug, company.name, company.origin, company.openJobs], ['greenhouse', 'beispielwerk', 'Beispielwerk', 'user', 0]);
    await read(request('/companies', 'POST', { url: 'https://boards.greenhouse.io/unbekannt' }), 400);
    await read(request('/companies', 'POST', { url: 'https://www.linkedin.com/company/beispiel' }), 400);
    assert.equal((await read<Company>(request(`/companies/${company.id}`, 'PATCH', { enabled: false }))).enabled, false);
    await read(request(`/companies/${company.id}`, 'DELETE')); await read(request(`/companies/${company.id}`, 'DELETE'), 404);
    const lead: Lead = { id: randomUUID(), kind: 'company', title: 'Muster', company: 'Muster', url: 'https://jobs.lever.co/muster', location: '', reason: 'Data team in Berlin', foundAt: new Date().toISOString(), status: 'new', seenInSearch: true, board: { provider: 'lever', slug: 'muster', openJobs: 3 } };
    jobs.store.leads.save(lead);
    assert.equal((await read<Lead>(request(`/leads/${lead.id}`, 'POST', { action: 'follow' }))).status, 'followed');
    assert.equal(jobs.snapshot().companies.at(-1)?.origin, 'scout');
    const prompt = await read<WritingPrompt>(request('/prompts', 'POST', { kind: 'cv', name: 'Mine', text: 'Keep the CV very short and clear.' }), 201);
    await read(request('/prompts/builtin-cv', 'PATCH', { name: 'x' }), 400); await read(request('/prompts/builtin-cv', 'DELETE'), 400);
    assert.equal((await read<WritingPrompt>(request(`/prompts/${prompt.id}/default`, 'POST', {}))).isDefault, true);
    assert.equal((await read<WritingPrompt>(request(`/prompts/${prompt.id}`, 'PATCH', { name: 'Short CV' }))).name, 'Short CV');
    await read(request(`/prompts/${prompt.id}`, 'DELETE'));
    assert.deepEqual(jobs.snapshot().prompts.filter(item => item.isDefault).map(item => item.id).sort(), ['builtin-cv', 'builtin-letter']);
  } finally { await app.close(); }
});

const kindOf = (request: unknown) => (request as { kind?: string }).kind;
const limitError = () => Object.assign(new Error('Failed to process successful response'), { cause: new Error('ChatGPT response failed (subscription_sharing_usage_limit_exceeded). secret body') });
/** Changes the draft of the profile and accepts it, as the review page does. */
function accept(workspace: WorkspaceService, change: (profile: Profile) => Partial<Profile>) {
  const draft = workspace.database.draft()!;
  workspace.database.saveDraft({ ...draft, ...change(draft) });
  workspace.database.acceptDraft(draft.id, draft.revision);
}
const withFact = (label: string, change: Partial<Profile['facts'][number]>) => ({ facts }: Profile) => ({ facts: facts.map(item => item.label === label ? { ...item, ...change } : item) });
const letterOf = ({ letter }: Draft) => ({ ...letter, paragraphs: letter.paragraphs.map(paragraph => paragraph.text) });

test('jobs of a paused track use no daily limit and get no documents, but kept and pasted ones do', async t => {
  const names = ['A', 'B', 'C', 'D', 'E', 'F'];
  const { jobs, search, workspace, site } = await setup(t, { jobs: names.map(name => posting(`data-${name}`, `Working Student Data Engineering ${name}`, { company_name: `Muster ${name} GmbH` })) });
  jobs.updateSettings({ matchesPerDay: 0 });
  const [first] = (await search()).jobs;
  jobs.updateJob(first.id, { stage: 'saved' });
  const pasted = jobs.addJob({ title: 'Data intern', company: 'Beispiel AG', location: '', url: '', description: 'We need help with SQL reports. '.repeat(5) });
  jobs.updateJob(pasted.id, { stage: 'new' });
  const draft = workspace.database.draft()!, [old] = draft.tracks;
  workspace.database.saveDraft({ ...draft, tracks: [{ ...old, enabled: false }, { ...old, id: randomUUID(), title: 'Robotics', titleDe: 'Robotik', keywords: ['robotics', 'ros'] }] });
  site.jobs.push(posting('robot', 'Working Student Robotics', { description: '<p>You build robots with ROS. Robotics is your daily work and you are enrolled at a university.</p>' }));
  jobs.updateSettings({ matchesPerDay: 5 });
  const { jobs: all, run } = await search();
  assert.deepEqual(all.filter(job => job.match).map(job => job.title).sort(), ['Data intern', 'Working Student Data Engineering A', 'Working Student Robotics']);
  assert.deepEqual([run?.matched, run?.notes], [3, []]);
  assert.deepEqual(all.filter(job => /Engineering [B-F]/.test(job.title)).map(job => [job.trackIds, !!job.draft]), Array(5).fill([[], false]));
});
test('a plan limit inside the stream or a refused sign-in stops ChatGPT at once and is shown openly', async t => {
  const { dir, jobs, search, asked, workspace, site } = await setup(t, { jobs: Array.from({ length: 6 }, (_, index) => posting(`job-${index}`, `Working Student Data Engineering ${index}`, { company_name: `Muster ${index} GmbH` })), reply: request => { if (kindOf(request) === 'match') throw limitError(); } });
  const limited = await search();
  assert.deepEqual([limited.run?.status, asked, limited.usedToday, limited.jobs.some(job => job.matchError)], ['completed', ['scout', 'match'], { matches: 0, drafts: 0 }, false]);
  assert.match(limited.run!.aiStopped!, /limit is reached/);
  assert.doesNotMatch(limited.run!.aiStopped!, /Karva continues in the next search/);
  jobs.updateSettings({ automatic: true });
  assert.match((await search()).run!.aiStopped!, /Karva continues in the next search\.$/);
  await jobs.requestMatch(limited.jobs[0].id); await jobs.settled();
  assert.match(jobs.snapshot().jobs[0].matchError!, /limit is reached/);
  assert.equal(jobs.snapshot().usedToday.matches, 0);
  assert.doesNotMatch(JSON.stringify(jobs.snapshot()), /secret body/);
  // The same through the real request code: the reason sits inside the error of the AI library.
  const real = globalThis.fetch; let calls = 0;
  globalThis.fetch = (async () => { calls++; return new Response(`data: ${JSON.stringify({ type: 'response.failed', response: { error: { code: 'subscription_sharing_usage_limit_exceeded' } } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } }); }) as typeof fetch;
  t.after(() => { globalThis.fetch = real; });
  const service = new JobService(workspace, { ask: model => createAsk(model, new CredentialStore(dir)), fetch: (async () => Response.json({ data: site.jobs, links: {} })) as typeof fetch, now: () => new Date(Date.now() + 48 * 3_600_000) });
  await service.startSearch(); await service.settled();
  const streamed = service.snapshot();
  assert.deepEqual([calls, streamed.usedToday.matches], [1, 0]);
  assert.match(streamed.run!.aiStopped!, /limit is reached/);
});
test('a refused sign-in is named, and a scout without an answer is tried again', async t => {
  let fail: (() => unknown) | undefined = () => { throw new Error('ChatGPT inference failed (HTTP 403).'); };
  const { jobs, search, asked } = await setup(t, { reply: request => kindOf(request) === 'scout' ? fail?.() : undefined });
  const refused = await search();
  assert.match(refused.run!.aiStopped!, /Reconnect it in Settings/);
  fail = hang; asked.length = 0;
  await jobs.startSearch('schedule'); await until(() => asked.length === 1);
  await jobs.makeRoom();
  fail = () => { throw new Error('ChatGPT inference failed (HTTP 500).'); };
  const scouts = async (trigger: 'user' | 'schedule') => { asked.length = 0; await search(trigger); return asked.filter(kind => kind === 'scout').length; };
  // Another failure is not repeated every hour, only when the user asks.
  assert.deepEqual([await scouts('schedule'), await scouts('schedule')], [1, 0]);
  fail = undefined;
  assert.deepEqual([await scouts('user'), await scouts('user')], [1, 0]);
  assert.equal(jobs.snapshot().run?.aiStopped, undefined);
});
test('documents from a fact the user took back show it and need a clear yes', async t => {
  const { jobs, search, workspace } = await setup(t);
  const { id } = (await search()).jobs[0], before = jobs.detail(id);
  assert.deepEqual([before.draftStale, before.draft!.issues.some(issue => /confirmed fact/.test(issue.problem))], [false, false]);
  accept(workspace, withFact('Skills', { status: 'excluded' }));
  const { draftStale, draft } = jobs.detail(id);
  assert.equal(draftStale, true);
  assert.deepEqual([...new Set(draft!.issues.filter(issue => /confirmed fact/.test(issue.problem)).map(issue => issue.where))], ['cv:6', 'letter:1']);
  assert.deepEqual(jobs.draft(draft!.id), draft);
  assert.throws(() => jobs.approveDraft(draft!.id, { revision: 0 }), (error: Error & { status?: number }) => error.status === 409 && /profile changed/.test(error.message));
  const approved = jobs.approveDraft(draft!.id, { revision: 0, confirm: true });
  assert.deepEqual([approved.issues, jobs.detail(id).draftStale], [draft!.issues, false]);
  // An approved version only gets the notice, and a sent one is history.
  accept(workspace, withFact('Skills', { status: 'accepted', value: 'Excel' }));
  assert.deepEqual([jobs.detail(id).draftStale, jobs.detail(id).draft], [true, approved]);
  jobs.updateJob(id, { stage: 'applied' });
  assert.equal(jobs.detail(id).draftStale, false);
});
test('saving an edit checks it against the facts of today and keeps every warning about untouched text', async t => {
  const invented = 'Coordinated the whole department and trained new colleagues in data analysis';
  const { jobs, search, workspace } = await setup(t, { reply: request => kindOf(request) === 'check' ? { issues: [{ where: 'letter:1', quote: 'words that are not in the text', problem: 'No fact shows this.' }, { where: 'letter:0', quote: 'join your data team', problem: 'Say which team.' }] }
    : kindOf(request) === 'write' ? { cvEdits: [{ paragraph: 6, action: 'rewrite', text: invented, factIds: [], reason: 'Sounds better.' }], letter: { subject: 'Application at Muster Daten', greeting: 'Dear Hiring Team,', closing: 'Kind regards',
      paragraphs: [{ text: 'I would like to join your data team.', factIds: [], postingQuote: 'You know Python' }, { text: 'I worked with Python and SQL.', factIds: [], postingQuote: '' }] }, missing: [] } : undefined });
  const { id } = (await search()).jobs[0], { draft } = jobs.detail(id), places = (item: Draft) => item.issues.map(issue => `${issue.by} ${issue.where}`).sort();
  const all = places(draft!);
  for (const place of ['code cv:6', 'code letter:1', 'checker letter:0', 'checker letter:1']) assert.ok(all.includes(place), place);
  const closing = await jobs.updateDraft(draft!.id, { revision: 0, cvEdits: [], letter: { ...letterOf(draft!), closing: 'Best regards' } });
  assert.deepEqual(places(closing), all);
  // Removing the first paragraph moves the second one with its warnings; words the user types need no link to a fact, now and later.
  const shorter = await jobs.updateDraft(draft!.id, { revision: 1, cvEdits: [{ paragraph: 6, action: 'rewrite', text: 'Data analysis for my studies' }], letter: { ...letterOf(closing), paragraphs: ['I worked with Python and SQL.'] } });
  assert.deepEqual(places(shorter).filter(place => !/subject/.test(place)), ['checker letter:0', 'code letter:0']);
  const again = await jobs.updateDraft(draft!.id, { revision: 2, cvEdits: [], letter: { ...letterOf(shorter), closing: 'Yours' } });
  assert.equal(again.issues.some(issue => issue.where === 'cv:6'), false);
  accept(workspace, withFact('Education', { value: 'B.Sc. Computer Science 2024–Present' }));
  assert.equal(jobs.detail(id).draftStale, true);
  await jobs.updateDraft(draft!.id, { revision: 3, cvEdits: [], letter: letterOf(again) });
  assert.equal(jobs.detail(id).draftStale, false);
});
test('an approved letter keeps the sender it was approved with, and a new version gets the current one', async t => {
  const { jobs, search, workspace } = await setup(t);
  const { id } = (await search()).jobs[0], draft = jobs.detail(id).draft!;
  jobs.approveDraft(draft.id, { revision: 0 });
  const before = await jobs.download(draft.id, 'letter');
  accept(workspace, withFact('Email', { value: 'new@example.org' })); accept(workspace, withFact('Name', { value: 'Lena Sommer' }));
  const after = await jobs.download(draft.id, 'letter');
  assert.equal(after.disposition, before.disposition);
  assert.deepEqual(await cvParagraphs(after.file), await cvParagraphs(before.file));
  const next = await jobs.updateDraft(draft.id, { revision: 0, cvEdits: [], letter: { ...letterOf(draft), closing: 'Best regards' } });
  assert.equal(next.sender, undefined);
  assert.deepEqual(jobs.approveDraft(next.id, { revision: 0, confirm: true }).sender, { name: 'Lena Sommer', contact: ['new@example.org'] });
});
test('a profile accepted during a search is used from the next batch on', async t => {
  const prompts: string[] = [];
  let change: (() => void) | undefined;
  const { jobs, search, workspace } = await setup(t, { jobs: Array.from({ length: 8 }, (_, index) => posting(`job-${index}`, `Working Student Data Engineering ${index}`, { company_name: `Muster ${index} GmbH` })),
    reply: request => { if (kindOf(request) === 'match') { prompts.push(request.prompt); change?.(); change = undefined; } } });
  change = () => accept(workspace, withFact('Skills', { value: 'Excel' }));
  jobs.updateSettings({ matchesPerDay: 12, draftsPerDay: 0 });
  const { jobs: all, run, usedToday } = await search();
  assert.deepEqual(prompts.map(prompt => /Excel/.test(prompt)), [false, true, true]);
  assert.deepEqual([all.some(job => job.match?.stale), run?.matched, usedToday.matches], [false, 8, 12]);
  change = () => { const draft = workspace.database.draft()!; workspace.database.saveDraft({ ...draft, tracks: draft.tracks.map(track => ({ ...track, enabled: false })) }); };
  accept(workspace, withFact('Skills', { value: 'Python' }));
  jobs.updateSettings({ matchesPerDay: 100, draftsPerDay: 3 });
  const stopped = await search();
  assert.deepEqual([stopped.run?.status, prompts.length, stopped.run?.drafted], ['completed', 4, 0]);
  assert.match(stopped.run!.notes.join(' '), /Approve at least one search track/);
});
test('a repost replaces an untouched job, adds its address to a kept one and is new after a rejection', async t => {
  const { jobs, search, site, clock } = await setup(t);
  jobs.updateSettings({ matchesPerDay: 0 });
  const [{ id }] = (await search()).jobs, later = () => { clock.now = new Date(clock.now.getTime() + 24 * 3_600_000); };
  const repost = (slug: string) => { later(); site.jobs = [posting(slug, 'Working Student Data Engineering (m/f/d)', { created_at: Math.floor(clock.now.getTime() / 1000) - 60 })]; };
  repost('two');
  assert.equal((await search()).run?.added, 0);
  assert.deepEqual([jobs.detail(id).job.url, jobs.detail(id).job.alsoOn], ['https://jobs.example.org/two', []]);
  jobs.updateJob(id, { stage: 'saved' }); repost('three');
  assert.equal((await search()).run?.added, 0);
  assert.deepEqual([jobs.detail(id).job.url, jobs.detail(id).job.alsoOn.map(other => other.url)], ['https://jobs.example.org/two', ['https://jobs.example.org/three']]);
  jobs.updateJob(id, { stage: 'rejected' }); repost('four');
  const after = await search();
  assert.deepEqual([after.run?.added, after.jobs.map(job => job.stage)], [1, ['rejected', 'new']]);
  // Listed twice at once: the same text is one job, another text is another opening.
  const [same, other] = ['five', 'six'].map(slug => posting(slug, 'Working Student Data Engineering (m/f/d)', { company_name: 'Beispiel AG' }));
  other.description = '<p>Python SQL data engineering. Our Hamburg warehouse group moves parcels, plans trucks, repairs scanners, answers suppliers, prints labels every morning.</p>';
  site.jobs = [posting('zero', 'Working Student Data Engineering', { company_name: 'Beispiel AG' }), same, other];
  assert.equal((await search()).run?.added, 2);
  assert.equal((await search()).run?.added, 0);
});
test('postings without a company name stay separate', async t => {
  const { search } = await setup(t, { jobs: ['one', 'two'].map(slug => posting(slug, 'Working Student Data Engineering', { company_name: '' })) });
  assert.equal((await search()).run?.added, 2);
});
test('a pasted text replaces the short one, also after a check', async t => {
  let wait = false;
  const { jobs, search, asked } = await setup(t, { reply: request => wait && kindOf(request) === 'match' ? hang() : undefined });
  const { id } = (await search()).jobs[0], text = 'You know Python and SQL. German C1 is required for this position. '.repeat(3).trim();
  const paste = (description = text) => jobs.addJob({ title: 'Working Student Data Engineering', company: 'Muster Daten', location: 'Berlin', url: '', description });
  const pasted = paste();
  assert.deepEqual([pasted.id, pasted.stage, pasted.description, pasted.match, pasted.history.some(entry => entry.message === 'You replaced the job text.')], [id, 'saved', text, undefined, true]);
  await search();
  assert.equal(jobs.detail(id).job.description, text);
  assert.ok(jobs.detail(id).job.match);
  assert.ok(paste(`  ${text.replaceAll(' ', '  ')}`).match, 'the same text keeps the check');
  wait = true; asked.length = 0;
  await jobs.requestMatch(id); await until(() => asked.length === 1);
  assert.throws(() => paste('Another text of the same job. '.repeat(5)), /working on this job/);
});
test('without a network the schedule tries again soon, but not forever', async t => {
  const { jobs, clock, site } = await setup(t, { automatic: true });
  jobs.start(); site.down = true;
  const waits: number[] = [];
  for (let attempt = 0; attempt < 5; attempt++) {
    let minutes = 0;
    for (const before = site.requests; site.requests === before; minutes++) { clock.now = new Date(clock.now.getTime() + 60_000); await jobs.tick(); await jobs.settled(); }
    waits.push(minutes);
  }
  assert.deepEqual(waits, [1, 2, 5, 15, 60]);
  site.down = false;
  clock.now = new Date(clock.now.getTime() + 3_600_000); await jobs.tick(); await jobs.settled();
  assert.equal(jobs.snapshot().run?.status, 'completed');
  assert.equal(Date.parse(jobs.snapshot().nextSearchAt!) - clock.now.getTime(), 3_600_000);
});
test('quitting while documents are written leaves a note and gives the daily limit back', async t => {
  const { jobs, search, asked, workspace, make } = await setup(t, { jobs: ['one', 'two'].map(slug => posting(slug, 'Working Student Data Engineering', { company_name: `Muster ${slug}` })), reply: request => kindOf(request) === 'write' ? hang() : undefined });
  jobs.updateSettings({ draftsPerDay: 0 });
  const [first, second] = (await search()).jobs;
  await jobs.requestDraft(first.id, {}); await jobs.requestDraft(second.id, {}); await until(() => asked.includes('write'));
  await jobs.close();
  const again = make(workspace);
  for (const { id } of [first, second]) assert.equal(again.detail(id).job.history.at(-1)!.message, 'Writing stopped because Karva was closed. Start it again.');
  assert.equal(again.snapshot().usedToday.drafts, 0);
  await again.close();
});
test('the application date can be corrected, and a wrong click does not change it', async t => {
  const { jobs, search, clock } = await setup(t);
  const { id } = (await search()).jobs[0], first = jobs.updateJob(id, { stage: 'applied' }).appliedAt;
  const later = (minutes: number) => { clock.now = new Date(clock.now.getTime() + minutes * 60_000); };
  later(10 * 24 * 60); jobs.updateJob(id, { stage: 'saved' }); later(1);
  assert.equal(jobs.updateJob(id, { stage: 'applied' }).appliedAt, first);
  jobs.updateJob(id, { stage: 'saved' }); later(60);
  assert.equal(jobs.updateJob(id, { stage: 'applied' }).appliedAt, clock.now.toISOString());
  assert.equal(jobs.updateJob(id, { appliedAt: '2024-05-03' }).appliedAt, '2024-05-03');
  assert.throws(() => jobs.updateJob(id, { appliedAt: '2024-02-31' }));
  assert.throws(() => jobs.updateJob(id, { appliedAt: '2999-01-01' }), /future/);
});
test('a job on a career page counts while the page shows it; job sites have an age limit that is explained', async t => {
  const old = Math.floor(Date.now() / 1000) - 40 * 86_400;
  const { jobs, search, clock } = await setup(t, { jobs: [posting('fresh', 'Working Student Data Engineering'), posting('old', 'Werkstudent Data Engineering', { created_at: old }), posting('sales', 'Head of Sales', { created_at: old, description: '<p>You lead our sales team.</p>' })] });
  jobs.updateSettings({ matchesPerDay: 0, sources: { companies: true } });
  for (const company of jobs.snapshot().companies) jobs.updateCompany(company.id, { enabled: false });
  const { run, jobs: [stored] } = await search();
  assert.match(run!.notes[0], /skipped 1 job that fits your tracks, because it is older than 21 days/);
  const board: Company = { id: randomUUID(), name: 'Muster', provider: 'lever', slug: 'muster', origin: 'user', enabled: true, checkedAt: clock.now.toISOString() };
  jobs.store.companies.save(board);
  const job = jobs.store.job(stored.id)!, online = (lastSeenAt: string, error?: string) => { jobs.store.companies.save({ ...board, error }); return (jobs as unknown as { online(job: Job): boolean }).online({ ...job, companyId: board.id, lastSeenAt }); };
  const yesterday = new Date(clock.now.getTime() - 86_400_000).toISOString();
  assert.deepEqual([online(clock.now.toISOString()), online(yesterday), online(yesterday, 'Did not answer.')], [true, false, true]);
});
test('a file name survives an emoji at the cut', () => {
  assert.match(attachment(['Lena', `${'A'.repeat(79)}🚀 Labs`, 'CV']), /A%F0%9F%9A%80%20-%20CV\.docx$/);
  assert.match(attachment(['Lena', 'A\ud83d', 'CV']), /filename="Lena - A - CV\.docx"/);
});
test('closing waits for a running token refresh, and a lock left by a crash is removed', async t => {
  const { dir, workspace } = await setup(t);
  await writeJson('credentials.json', { ...(await loadCredentials(dir))!, expires_at: 0 }, dir);
  let answer!: (response: Response) => void;
  const store = new CredentialStore(dir, () => new Promise<Response>(done => { answer = done; }));
  Object.assign(workspace, { store });
  const refresh = store.current(); await until(() => !!answer);
  let closed = false;
  const closing = workspace.close().then(() => { closed = true; });
  await new Promise(done => setTimeout(done, 20)); assert.equal(closed, false);
  answer(Response.json({ access_token: 'new', refresh_token: 'new-refresh', token_type: 'Bearer', expires_in: 3600 }));
  await closing; await refresh;
  assert.equal((await loadCredentials(dir))?.refresh_token, 'new-refresh');
  const path = join(dir, 'credentials.lock'), work = () => withCredentialLock(async () => 'done', dir);
  await assert.rejects(access(path));
  await writeFile(path, JSON.stringify({ pid: 2 ** 30 }), { mode: 0o600 });
  assert.equal(await work(), 'done');
  await writeFile(path, JSON.stringify({ pid: process.pid }), { mode: 0o600 });
  await assert.rejects(work, /Another process owns/);
  // Unreadable: perhaps just being written, except when the app starts and has the workspace to itself.
  await writeFile(path, '', { mode: 0o600 });
  await assert.rejects(work, /Another process owns/);
  assert.equal(await clearStaleLock(dir, () => true), true);
  assert.equal(await work(), 'done');
});
test('a closed job stays closed while its second address is online, and only a later posting is new', async t => {
  const at = (date: Date) => Math.floor(date.getTime() / 1000), title = 'Working Student Data Engineering (m/f/d)', day = 86_400_000;
  for (const stage of ['dismissed', 'rejected', 'withdrawn'] as const) {
    const { jobs, search, site, clock } = await setup(t, { jobs: [posting('a', title, { created_at: at(new Date()) - 7200 }), posting('b', title)] });
    const [{ id, alsoOn }] = (await search()).jobs;
    assert.deepEqual(alsoOn.map(other => other.url), ['https://jobs.example.org/b']);
    const closed = clock.now = new Date(clock.now.getTime() + 3 * day);
    jobs.updateJob(id, { stage });
    clock.now = new Date(closed.getTime() + 2 * day);
    // The same address counts as known even with a new date; an unknown one from before the decision is no news either.
    for (const listed of [posting('b', title), posting('b', title, { created_at: at(closed) + 3600 }), posting('c', title, { created_at: at(closed) - 3600 })]) {
      site.jobs = [listed];
      const { run, jobs: all, usedToday } = await search();
      assert.deepEqual([run?.added, all.map(job => job.stage), usedToday.matches], [0, [stage], 0]);
    }
    site.jobs = [posting('d', title, { created_at: at(closed) + 3600 })];
    assert.equal((await search()).run?.added, 1);
  }
});
test('an application weeks after a wrong click gets its own date', async t => {
  const { jobs, search, clock } = await setup(t);
  const later = (minutes: number) => { clock.now = new Date(clock.now.getTime() + minutes * 60_000); };
  const { id } = (await search()).jobs[0], first = jobs.updateJob(id, { stage: 'applied' }).appliedAt;
  later(1); jobs.updateJob(id, { stage: 'saved' });
  later(21 * 24 * 60); await jobs.requestDraft(id, {}); await jobs.settled();
  assert.equal(jobs.detail(id).job.stage, 'preparing');
  later(8);
  const second = jobs.updateJob(id, { stage: 'applied' }).appliedAt;
  assert.notEqual(second, first); assert.equal(second, clock.now.toISOString());
  // Straight back from a later step is still a correction.
  later(60); jobs.updateJob(id, { stage: 'interview' }); jobs.updateJob(id, { stage: 'saved' }); later(1);
  assert.equal(jobs.updateJob(id, { stage: 'applied' }).appliedAt, second);
});
test('a pasted text survives moving the job back to new', async t => {
  const { jobs, search, site, workspace, make } = await setup(t);
  jobs.updateSettings({ matchesPerDay: 0 });
  const { id } = (await search()).jobs[0], text = 'You know Python and SQL. German C1 is required for this position. '.repeat(3).trim();
  jobs.addJob({ title: 'Working Student Data Engineering', company: 'Muster Daten', location: 'Berlin', url: '', description: text });
  jobs.updateJob(id, { stage: 'dismissed' }); jobs.updateJob(id, { stage: 'new' });
  assert.equal((await search()).jobs[0].stage, 'new');
  site.jobs = [posting('two', 'Working Student Data Engineering (m/f/d)')];
  await search();
  assert.equal(jobs.detail(id).job.description, text);
  assert.equal(make(workspace).detail(id).job.ownText, true);
});
test('an old check is announced for the next search only when that search will renew it', async t => {
  const { jobs, search, site, clock, workspace } = await setup(t, { jobs: ['one', 'two', 'three', 'four'].map(slug => posting(slug, 'Working Student Data Engineering', { company_name: `Muster ${slug}` })) });
  jobs.updateSettings({ draftsPerDay: 0 });
  const { jobs: [fresh, , lost, kept] } = await search();
  const old = () => jobs.snapshot().jobs.map(({ match }) => [match?.stale, match?.recheck]);
  assert.deepEqual(old(), Array(4).fill([false, false]));
  clock.now = new Date(clock.now.getTime() + 9 * 86_400_000);
  jobs.updateJob(kept.id, { stage: 'saved' });
  jobs.store.saveJob({ ...jobs.store.job(fresh.id)!, lastSeenAt: clock.now.toISOString() });
  jobs.store.saveJob({ ...jobs.store.job(lost.id)!, lastSeenAt: clock.now.toISOString(), title: 'Head of Sales', description: 'You lead our sales team.', trackIds: [] });
  accept(workspace, withFact('Skills', { value: 'Python, SQL, Excel' }));
  assert.deepEqual(old(), [[true, true], [true, false], [true, false], [true, true]]);
  site.jobs = [];
  const { run } = await search();
  assert.equal(run?.matched, 2);
  assert.deepEqual(old(), [[false, false], [true, false], [true, false], [false, false]]);
});
test('a stop of ChatGPT is forgotten after the next answer, a new sign-in or a CV reading, not after another failure', async t => {
  let status = 403;
  const { jobs, search, workspace, make } = await setup(t, { reply: () => { if (status) throw new Error(`ChatGPT inference failed (HTTP ${status}).`); } });
  const shown = () => { const { run } = jobs.snapshot(); return [run!.aiStopped, ...run!.notes].filter(text => /Reconnect it/.test(text ?? '')).length; };
  const { id } = (await search()).jobs[0];
  assert.equal(shown(), 2);
  await jobs.requestMatch(id); await jobs.settled();
  assert.equal(shown(), 2);
  status = 0; await jobs.requestMatch(id); await jobs.settled();
  assert.equal(shown(), 0);
  status = 403; await search(); assert.equal(shown(), 2);
  workspace.signIns++; assert.equal(shown(), 0);
  assert.equal(make(workspace).snapshot().run?.aiStopped, undefined);
  // Refused again after that sign-in: the message is back.
  await search(); assert.deepEqual([shown(), shown()], [2, 2]);
  const read = (createdAt: string) => workspace.database.saveRun({ id: randomUUID(), documentId: workspace.database.document()!.id, status: 'completed', stage: 'ready', model: 'test-model', createdAt, events: [] });
  read('2020-01-01T00:00:00.000Z'); assert.equal(shown(), 2);
  read('2099-01-01T00:00:00.000Z'); assert.equal(shown(), 0);
});
const team = ['Test Model', 'GPT-6.2 Sol', 'GPT-6.1 Terra'];
test('every part uses its own model and level, the documents name writer and checker, and the list is read once', async t => {
  const { jobs, search, used, lists, clock, site, workspace } = await setup(t, { models: team });
  const { id } = (await search()).jobs[0];
  assert.deepEqual([...new Set(used)], ['scout gpt-6.1-terra medium', 'match gpt-6.1-terra medium', 'write gpt-6.2-sol high', 'check gpt-6.1-terra high']);
  const { job, draft } = jobs.detail(id);
  assert.deepEqual([job.match?.model, draft?.model, draft?.checkerModel], ['gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.1-terra']);
  assert.deepEqual(jobs.snapshot().run?.notes, []);
  await workspace.models.save({ choices: { write: { model: '', thinking: 'low' }, check: { model: 'gpt-6.2-sol', thinking: 'auto' } } });
  site.jobs.push(posting('two', 'Werkstudent Data Engineering', { location: 'Hamburg' })); clock.now = new Date(clock.now.getTime() + 3_600_000); used.length = 0;
  const second = (await search()).jobs[1];
  assert.deepEqual([...new Set(used)], ['match gpt-6.1-terra medium', 'write test-model low', 'check gpt-6.2-sol auto']);
  assert.deepEqual([jobs.detail(second.id).draft?.model, jobs.detail(second.id).draft?.checkerModel], ['test-model', 'gpt-6.2-sol']);
  assert.equal(lists.count, 1);
});
test('a model that is gone or an unreadable list means the main model, and the search says so', async t => {
  const { search, used, lists, workspace } = await setup(t, { models: team });
  await workspace.models.save({ choices: { match: { model: 'gpt-6.2-sol', thinking: 'high' } } });
  lists.names = ['Test Model', 'GPT-6.1 Terra']; workspace.models.expire();
  const gone = await search();
  assert.deepEqual([...new Set(used)], ['scout gpt-6.1-terra medium', 'match test-model auto', 'write test-model auto', 'check gpt-6.1-terra high']);
  assert.deepEqual(gone.run?.notes, ['gpt-6.2-sol is not available to your ChatGPT account now, so “Job check” used your main model. You can choose another one in Settings.']);
  lists.names = undefined; workspace.models.forget();
  assert.match((await search()).run!.notes.join(), /could not read the list of ChatGPT models/);
});
test('a refused thinking level names the part, uses nothing of the day and leaves the other parts alone', async t => {
  let refused: string[] = ['match'];
  const { jobs, search, asked, used } = await setup(t, { models: team, reply: request => { if (refused.includes(kindOf(request)!)) throw new Error('ChatGPT inference failed (HTTP 400). secret body'); }, jobs: Array.from({ length: 6 }, (_, index) => posting(`job-${index}`, `Working Student Data Engineering ${index}`, { company_name: `Muster ${index} GmbH` })) });
  const first = await search();
  assert.deepEqual([asked, first.usedToday, first.run?.status, first.run?.aiStopped], [['scout', 'match'], { matches: 0, drafts: 0 }, 'completed', undefined]);
  assert.deepEqual(first.run?.notes, ['ChatGPT refused the request for “Job check” (HTTP 400). GPT-6.1 Terra may not support the thinking level “Medium”. Choose “Automatic” or another model in Settings under “AI models”.']);
  assert.equal(first.jobs.filter(job => job.matchError?.includes('“Job check”')).length, 4);
  refused = ['write']; asked.length = 0;
  const second = await search();
  // A second job is tried, because the first posting could be the reason. After that the model is to blame.
  assert.deepEqual([asked.filter(kind => kind === 'write').length, second.run?.matched, second.usedToday], [2, 6, { matches: 6, drafts: 0 }]);
  assert.match(second.run!.notes.join(), /“Writer” \(HTTP 400\)/);
  refused = ['check']; jobs.updateSettings({ draftsPerDay: 1 });
  const third = await search(), { draft } = jobs.detail(third.jobs.find(job => job.draft)!.id);
  assert.deepEqual([third.run?.drafted, draft?.uncheckedByAi, draft?.checkerModel, draft?.model], [1, true, undefined, 'gpt-6.2-sol']);
  assert.match(draft!.uncheckedReason!, /“Checker” \(HTTP 400\)\. GPT-6\.1 Terra may not support the thinking level “High”/);
  assert.match(third.run!.notes.join(), /“Checker”/);
  assert.doesNotMatch(JSON.stringify([third, draft]), /secret body/);
  assert.equal(new Set(used.filter(entry => entry.startsWith('match'))).size, 1);
});
test('one posting that ChatGPT refuses does not stop the documents of other jobs, and another model tries it again', async t => {
  let bad = true;
  const { jobs, search, asked, workspace } = await setup(t, { models: team, reply: request => { if (bad && kindOf(request) === 'write' && request.prompt.includes('Bad GmbH')) throw new Error('ChatGPT inference failed (HTTP 400).'); },
    jobs: [posting('bad', 'Working Student Data Engineering', { company_name: 'Bad GmbH' }), posting('good', 'Data Working Student', { company_name: 'Good GmbH' })] });
  const drafted = () => jobs.snapshot().jobs.filter(job => job.draft).map(job => job.company), first = await search();
  assert.deepEqual([drafted(), first.usedToday.drafts], [['Good GmbH'], 1]);
  assert.match(first.run!.notes.join(), /refused to write the documents for “Working Student Data Engineering” at Bad GmbH/);
  asked.length = 0; await search(); assert.equal(asked.includes('write'), false);
  bad = false; await workspace.models.save({ choices: { write: { model: '', thinking: 'auto' } } });
  await search(); assert.deepEqual(drafted().sort(), ['Bad GmbH', 'Good GmbH']);
});

const feed = (id: string, extra: Partial<Feed> = {}): Feed => ({ id, name: `Werk ${id}`, kind: 'successfactors', group: 'company', url: `https://${id}.example.org/feed`, every: 12, ...extra });
const listed = (sourceId: string, company: string, extra: object = {}) => ({ source: 'feed', sourceId, url: `https://jobs.example.org/werk/${sourceId}`, title: 'Working Student Data Engineering', company, location: 'Berlin, Germany', remote: false, description: 'Data engineering with Python and SQL for our data team in the plant.', ...extra });
const hours = (clock: { now: Date }, count: number) => { clock.now = new Date(clock.now.getTime() + count * 3_600_000); };
const onlyFeeds = (jobs: JobService) => { jobs.updateSettings({ matchesPerDay: 0, scoutDaily: false, sources: { arbeitnow: false, companies: true } }); for (const company of jobs.snapshot().companies) if (company.provider !== 'feed') jobs.updateCompany(company.id, { enabled: false }); };

test('career sites are offered once, read when due, and a site not read again keeps its jobs', async t => {
  const read: string[] = [], list = [feed('eins'), feed('zwei', { every: 24 }), feed('portal', { group: 'platform' })];
  const { jobs, make, workspace, search, clock } = await setup(t, { feeds: { list, read: async ({ id }) => { read.push(id); return id === 'portal' ? [listed('p1', 'Portal Muster GmbH')] : [listed(`${id}-1`, id === 'eins' ? 'Eins AG' : 'Zwei AG')]; } } });
  const feeds = () => jobs.snapshot().companies.filter(company => company.provider === 'feed');
  assert.deepEqual(feeds().map(({ slug, origin, group, enabled }) => [slug, origin, group, enabled]), [['eins', 'starter', 'company', true], ['zwei', 'starter', 'company', true], ['portal', 'starter', 'platform', true]]);
  onlyFeeds(jobs);
  const first = await search();
  assert.deepEqual([first.run?.status, first.run?.added, first.run?.sources.map(source => [source.source, source.fetched, source.kept])], ['completed', 3, [['Career sites of companies', 2, 2], ['Job platforms', 1, 1]]]);
  assert.deepEqual(first.jobs.map(job => [job.source, !!job.companyId]).sort(), [['Werk eins', true], ['Werk portal', false], ['Werk zwei', true]]);
  assert.equal(jobs.detail(first.jobs.find(job => job.source === 'Werk portal')!.id).job.history[0].message, 'Found on Werk portal.');
  const online = () => jobs.store.jobs().every(job => (jobs as unknown as { online(job: Job): boolean }).online(job));
  hours(clock, 1);
  const quiet = await search();
  assert.deepEqual([quiet.run?.status, quiet.run?.sources, quiet.run?.notes.filter(note => /source/.test(note)), read.length, online()], ['completed', [], [], 3, true]);
  hours(clock, 11.5); await search();
  assert.deepEqual([read.slice(3).sort(), online()], [['eins', 'portal'], true]);
  // A removed site never returns, also not after a restart.
  jobs.removeCompany(feeds()[0].id); await jobs.close();
  assert.deepEqual(make(workspace).snapshot().companies.filter(company => company.provider === 'feed').map(company => company.slug), ['zwei', 'portal']);
});
test('a job of a site that was not read is not taken for a closed one', async t => {
  // Both sites belong to one employer name, so the second advert has the key of the first.
  const { jobs, search, clock } = await setup(t, { feeds: { list: [feed('eins', { name: 'Werk' }), feed('zwei', { name: 'Werk', every: 1 })], read: async ({ id }) => id === 'eins' ? [listed('1', 'Werk AG')] : clock.late ? [listed('2', 'Werk AG')] : [] } }) as Awaited<ReturnType<typeof setup>> & { clock: { now: Date; late?: boolean } };
  onlyFeeds(jobs);
  const [{ id, url }] = (await search()).jobs;
  clock.late = true; hours(clock, 2); await search();
  const { job } = jobs.detail(id);
  assert.deepEqual([jobs.snapshot().jobs.length, job.url, job.alsoOn.map(other => other.url)], [1, url, ['https://jobs.example.org/werk/2']]);
});
test('a site that shows only its newest hits keeps jobs open for two weeks or until their deadline', async t => {
  let later = false;
  const list = [feed('teil', { partial: true }), feed('ganz')], day = 24, dates = { closesAt: new Date(Date.now() + 5 * 86_400_000).toISOString() };
  const { jobs, search, clock } = await setup(t, { feeds: { list, read: async ({ id }) => later ? [listed(`${id}-new`, 'Neu AG', { title: 'Werkstudent Data Engineering Neu' })] : [listed(`${id}-1`, `${id} AG`), listed(`${id}-2`, `${id} AG`, { location: 'Hamburg', ...dates })] } });
  onlyFeeds(jobs); await search(); later = true;
  const open = () => jobs.store.jobs().filter(job => (jobs as unknown as { online(job: Job): boolean }).online(job)).map(job => job.sourceId).filter(id => !/new/.test(id));
  hours(clock, 13); await search(); assert.deepEqual(open(), ['teil:teil-1', 'teil:teil-2']);
  hours(clock, 5 * day); await search(); assert.deepEqual(open(), ['teil:teil-1']);
  hours(clock, 8 * day); await search(); assert.deepEqual(open(), ['teil:teil-1']);
  hours(clock, 1 * day); await search(); assert.deepEqual(open(), []);
});
test('two languages of one advert are stored once, also when one of them goes away', async t => {
  const german = 'Du arbeitest mit Python und SQL für das Team und die Kollegen bei uns. Data Engineering mit Airflow und Kubernetes.', english = 'You work with Python and SQL for the team and our colleagues. Data engineering with Airflow and Kubernetes.';
  let list = [listed('1-de', 'Werk AG', { description: german }), listed('1-en', 'Werk AG', { description: english })];
  const { jobs, search, clock } = await setup(t, { feeds: { list: [feed('eins')], read: async () => list } });
  onlyFeeds(jobs);
  const ids = async () => { const { jobs: all } = await search(); hours(clock, 13); return all.map(job => job.sourceId); };
  assert.deepEqual([await ids(), await ids()], [['eins:1-de'], ['eins:1-de']]);
  list = [list[1]]; assert.deepEqual(await ids(), ['eins:1-en']);
  // The one already known stays, even though the other one would now be chosen.
  list = [listed('1-de', 'Werk AG', { description: german }), ...list]; assert.deepEqual(await ids(), ['eins:1-en']);
});
test('new search tracks do not bring every site forward, and the search says what follows', async t => {
  let read = 0;
  const { jobs, search, clock, workspace } = await setup(t, { feeds: { list: [feed('eins')], read: async (_, context) => { read++; context.waiting?.(3); return []; } } });
  onlyFeeds(jobs); assert.deepEqual((await search()).run!.notes.filter(note => /pages|earlier/.test(note)), []);
  const draft = workspace.database.draft()!;
  workspace.updateDraft({ id: draft.id, revision: draft.revision, facts: draft.facts.map(({ id, value, status }) => ({ id, value, status })), tracks: draft.tracks.map(track => ({ ...track, keywords: ['statistics'] })) });
  hours(clock, 2);
  assert.match((await search()).run!.notes.join(), /1 career site was last read for your earlier search tracks/); assert.equal(read, 1);
  hours(clock, 10); assert.doesNotMatch((await search()).run!.notes.join(), /earlier/); assert.equal(read, 2);
});
test('many unopened job pages are mentioned briefly', async t => {
  const { jobs, search } = await setup(t, { feeds: { list: ['a', 'b', 'c', 'd', 'e'].map(id => feed(id)), read: async ({ id }, context) => { context.waiting?.(id.charCodeAt(0)); return []; } } });
  Object.assign((jobs as unknown as { options: { feeds: { list: Feed[]; readers: object } } }).options.feeds, { list: ['a', 'b', 'c', 'd', 'e'].map(id => feed(id, { kind: 'jobposting' })), readers: { jobposting: async ({ id }: Feed, context: Parameters<FeedReader>[1]) => { context.waiting?.(id.charCodeAt(0)); return []; } } });
  onlyFeeds(jobs);
  assert.ok((await search()).run!.notes.includes('Karva opens job pages slowly, the best fitting ones first. More pages follow in later searches: 101 of Werk e, 100 of Werk d, 99 of Werk c and some of 2 more sites.'));
});
test('the same job from a job site and a career site stays one job', async t => {
  const { jobs, search } = await setup(t, { feeds: { list: [feed('muster')], read: async () => [listed('9', 'Muster Daten')] } });
  jobs.updateSettings({ matchesPerDay: 0, scoutDaily: false }); await search();
  onlyFeeds(jobs); const { jobs: [only, ...rest], run } = await search();
  assert.deepEqual([rest.length, run?.added, only.source, only.alsoOn], [0, 0, 'arbeitnow', [{ source: 'Werk muster', url: 'https://jobs.example.org/werk/9' }]]);
});
test('a stopped search loses no reading and asks no site twice; a refusal is remembered', async t => {
  const read: string[] = [];
  const { jobs, search } = await setup(t, { feeds: { list: [feed('eins'), feed('nein'), feed('zwei')], read: async ({ id }) => { read.push(id); if (id === 'nein') throw new FeedRefused('x'); return id === 'zwei' && read.length < 4 ? hang() : [listed(id, `${id} AG`)]; } } });
  onlyFeeds(jobs);
  await jobs.startSearch(); await until(() => read.length === 3); jobs.cancelSearch(); await jobs.settled();
  assert.deepEqual([jobs.snapshot().run?.status, jobs.snapshot().companies.some(company => company.checkedAt)], ['cancelled', false]);
  const { run, jobs: found, companies } = await search();
  assert.deepEqual([read, run?.added, found.length], [['eins', 'nein', 'zwei', 'zwei'], 2, 2]);
  assert.ok(Date.parse(companies.find(company => company.slug === 'nein')!.pausedUntil!) > Date.now() + 23 * 3_600_000);
});
test('opened job pages are remembered for their version and forgotten after 90 days', async t => {
  const { workspace, jobs } = await setup(t), day = (count: number) => new Date(Date.UTC(2026, 0, 1 + count)), page = { ...listed('1', 'Muster'), postedAt: '2026-01-01T00:00:00.000Z' };
  const pages = jobs.store.pages(day(0));
  pages.set('https://a.example.org/1', 'v1', page); pages.set('https://a.example.org/2', '', null);
  assert.deepEqual([pages.get('https://a.example.org/1', 'v1'), pages.get('https://a.example.org/1', 'v2'), pages.get('https://a.example.org/2', ''), pages.get('https://a.example.org/3', '')], [page, undefined, null, undefined]);
  // Still in use after two months, so it stays; the other one goes.
  assert.ok(jobs.store.pages(day(60)).get('https://a.example.org/1', 'v1'));
  jobs.store.prune(day(100));
  assert.deepEqual([jobs.store.pages(day(100)).get('https://a.example.org/1', 'v1'), jobs.store.pages(day(100)).get('https://a.example.org/2', '')], [page, undefined]);
  assert.equal(workspace.database.db.prepare('SELECT count(*) AS n FROM job_pages').get()!.n, 1);
});
test('keys: stored privately, never sent back, checked strictly and used from the next search on', async t => {
  const { dir, workspace, jobs, jooble, search, clock } = await setup(t), appId = 'ab12cd34', appKey = 'c0ffee'.repeat(5) + 'ab', joobleKey = '11111111-2222-3333-4444-555555555555';
  const app = await createWorkspaceApp({ dir, service: workspace, jobs: () => jobs });
  try {
    const cookie = (await fetch(app.launchUrl, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0];
    const put = async (body: unknown, origin = app.origin) => { const response = await fetch(`${app.origin}/api/jobs/keys`, { method: 'PUT', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) }); return [response.status, await response.text()] as const; };
    const everything = async () => (await Promise.all(['/jobs', '/workspace', '/jobs/keys'].map(async path => (await fetch(`${app.origin}/api${path}`, { headers: { cookie } })).text()))).join();
    assert.equal((await put({ joobleKey }, 'https://example.org'))[0], 403);
    for (const bad of [{ joobleKey: '../../x'.repeat(5) }, { joobleKey: 'short' }, { joobleKey: `${joobleKey}\n` + 'x' }, { adzunaAppId: appId }, { adzunaAppId: appId, adzunaAppKey: 'geheim?&=' }, { other: 'x' }, { joobleKey: 5 }]) {
      const [status, text] = await put(bad);
      assert.equal(status, 400, JSON.stringify(bad)); assert.doesNotMatch(text, /geheim|\.\./);
    }
    assert.deepEqual(await put({ adzunaAppId: ` ${appId} `, adzunaAppKey: appKey, joobleKey }), [200, '{"adzunaReady":true,"joobleReady":true}']);
    assert.deepEqual([jobs.snapshot().adzunaReady, jobs.snapshot().joobleReady], [true, true]);
    for (const secret of [appId, appKey, joobleKey]) assert.equal((await everything()).includes(secret), false);
    assert.deepEqual(await loadSourceKeys(dir), { adzunaAppId: appId, adzunaAppKey: appKey, joobleKey });
    assert.equal((await stat(join(dir, 'source-keys.json'))).mode & 0o777, 0o600);
    jobs.updateSettings({ matchesPerDay: 0, scoutDaily: false, sources: { arbeitnow: false } });
    // Few searches a day, because the free plan has 100 requests.
    const first = await search();
    assert.deepEqual([first.run?.sources.map(source => source.source), first.run?.added], [['jooble'], 1]);
    const once = jooble.length; assert.ok(once >= 1 && once <= 8);
    hours(clock, 1); assert.deepEqual([(await search()).run?.notes.filter(note => /source/.test(note)), jooble.length], [[], once]);
    hours(clock, 2); await search(); assert.equal(jooble.length, once * 2);
    assert.equal(JSON.stringify(jobs.snapshot()).includes(joobleKey), false);
    assert.deepEqual(await put({ adzunaAppKey: '' }), [200, '{"adzunaReady":false,"joobleReady":true}']);
    assert.deepEqual(await put({ joobleKey: '' }), [200, '{"adzunaReady":false,"joobleReady":false}']);
    assert.deepEqual(await loadSourceKeys(dir), {});
  } finally { await app.close(); }
  await writeFile(join(dir, 'source-keys.json'), 'broken'); assert.deepEqual(await loadSourceKeys(dir), {});
});
test('a Jooble key replaced during a search is asked in the next one', async t => {
  let release!: () => void; const wait = new Promise<void>(done => { release = done; });
  const { jobs, search, jooble, clock } = await setup(t, { env: { keys: { joobleKey: 'a'.repeat(36) } }, feeds: { list: [feed('eins')], read: async () => { await wait; return []; } } });
  onlyFeeds(jobs); await jobs.startSearch(); await until(() => jooble.length > 0);
  await new Promise(done => setTimeout(done, 20));
  await jobs.saveKeys({ joobleKey: 'b'.repeat(36) }); release(); await jobs.settled();
  const once = jooble.length; hours(clock, 1); await search(); assert.equal(jooble.length, once * 2);
  hours(clock, 1); await search(); assert.equal(jooble.length, once * 2);
});
test('keys from the environment still work, and stored ones go first', async t => {
  const { jobs } = await setup(t, { env: { adzuna: { appId: 'env', appKey: 'env' }, jooble: 'environment-key-1234567890' } });
  assert.deepEqual([jobs.snapshot().adzunaReady, jobs.snapshot().joobleReady], [true, true]);
  assert.deepEqual(await jobs.saveKeys({ adzunaAppId: '', joobleKey: '' }), { adzunaReady: true, joobleReady: true });
});
test('changing one source switch leaves the others alone', async t => {
  const { jobs } = await setup(t);
  assert.equal(jobs.updateSettings({ sources: { jooble: false } }).sources.jooble, false);
  assert.equal(jobs.updateSettings({ sources: { adzuna: true } }).sources.jooble, false);
});
