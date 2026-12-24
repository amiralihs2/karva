import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Ask, AskOptions } from '../src/ai.ts';
import type { Profile } from '../src/domain.ts';
import { readCv } from '../src/documents.ts';
import { cvParagraphs } from '../src/jobs/docx.ts';
import { attachment, JobService, keptFindings, senderDetails } from '../src/jobs/service.ts';
import { JobStore } from '../src/jobs/store.ts';
import type { Company, Draft, Job, JobDetail, JobsSnapshot, Lead, WritingPrompt } from '../src/jobs/types.ts';
import { createWorkspaceApp } from '../src/server.ts';
import { issuer } from '../src/siwc.ts';
import { writeJson } from '../src/storage.ts';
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
async function setup(t: TestContext, options: { connected?: boolean; accepted?: boolean; reply?: Reply; jobs?: object[]; automatic?: boolean } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'karva-jobs-test-'));
  if (options.connected !== false) await writeJson('credentials.json', { issuer, subject: 'jobs-test', client_id: 'test-client', ext_agent_host_id: 'urn:uuid:test', id_token: 'test-only', access_token: 'test-only', refresh_token: 'test-only', token_type: 'Bearer', scopes: ['chatgpt.tokens.use.direct'], expires_at: Date.now() + 3_600_000, model: 'test-model' }, dir);
  const workspace = new WorkspaceService(dir);
  const buffer = await readFile(new URL('./fixtures/sample-cv.docx', import.meta.url));
  const document = await readCv(buffer, 'sample.docx');
  workspace.database.addDocument(document, buffer);
  const skills = fact('Skills', 'skill', 'Python, SQL, data analysis');
  const facts = [fact('Name', 'identity', 'Lena Winter'), fact('Email', 'identity', 'lena.winter@example.org'), fact('Education', 'education', 'M.Sc. Computer Science 2024–Present'), skills];
  const profile: Profile = { id: randomUUID(), documentId: document.id, revision: 0, facts, questions: [], createdAt: new Date().toISOString(),
    tracks: [{ id: randomUUID(), title: 'Data engineering', titleDe: 'Werkstudent Data Engineering', keywords: ['data engineering', 'python', 'sql'], reason: 'Python and SQL.', evidenceFactIds: [], enabled: true, approved: true, locations: ['Germany'], languages: ['English', 'German'], employmentTypes: ['Working student', 'Internship'] }] };
  workspace.database.saveDraft(profile);
  if (options.accepted !== false) workspace.database.acceptDraft(profile.id, 0);
  const clock = { now: new Date() }, site = { jobs: options.jobs ?? [posting('one', 'Working Student Data Engineering (m/f/d)')], requests: 0, down: false }, asked: string[] = [];
  const answers: Record<string, Reply> = {
    match: ({ prompt }) => ({ matches: (JSON.parse(prompt).postings as { jobId: string }[]).map(({ jobId }) => ({ jobId, summary: 'A good fit.', requirements: ['You know Python', 'write SQL queries', 'enrolled at a university'].map(quote => requirement(quote, [skills.id])), blockers: [], postingLanguage: 'English' })) }),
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
  const transport = (async (input: string | URL) => {
    site.requests++;
    if (site.down) throw new Error('offline');
    const url = String(input);
    if (url.startsWith('https://www.arbeitnow.com/')) return Response.json({ data: site.jobs, links: {} });
    if (url.includes('greenhouse.io') && url.includes('beispielwerk')) return Response.json({ jobs: [], name: 'Beispielwerk' });
    return new Response('', { status: 404 });
  }) as typeof fetch;
  const make = (service: WorkspaceService) => new JobService(service, { ask: () => ask, fetch: transport, now: () => new Date(clock.now) });
  const jobs = make(workspace);
  jobs.updateSettings({ automatic: !!options.automatic, sources: { companies: false, himalayas: false, adzuna: false } });
  t.after(async () => { await jobs.close(); await workspace.close().catch(() => {}); await rm(dir, { recursive: true, force: true }); });
  const search = async (trigger?: 'user' | 'schedule') => { await jobs.startSearch(trigger); await jobs.settled(); return jobs.snapshot(); };
  return { dir, workspace, jobs, make, clock, site, asked, search, skills, profile };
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
  assert.match(first.run!.notes.join(' '), /limit of 5 comparisons is used\. 2 more jobs are waiting/);
  assert.equal(asked.filter(kind => kind === 'scout').length, 1);
  assert.equal((await search()).run?.matched, 0);
  clock.now = new Date(clock.now.getTime() + 26 * 3_600_000);
  const next = await search('schedule');
  assert.deepEqual([next.run?.matched, next.run?.drafted], [2, 1]);
  // Once a day at most, and a scheduled search respects that the user switched it off.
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
  const reopened = new WorkspaceService(dir), again = make(reopened);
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
    const [job] = snapshot.jobs;
    const detail = await read<JobDetail>(request(`/jobs/${job.id}`));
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
