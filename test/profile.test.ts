import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readCv } from '../src/documents.ts';
import { buildProfile } from '../src/profile.ts';
import { cleanValue, factFields, isUnsupported, quoteSegments, setupProgress, sharedTrackFilters, trackNames } from '../src/facts.ts';
import { WorkspaceDatabase } from '../src/database.ts';
import { WorkspaceService } from '../src/workspace.ts';
import { writeJson } from '../src/storage.ts';
import { issuer } from '../src/siwc.ts';
import type { Extraction } from '../src/domain.ts';

export const fixturePath = new URL('./fixtures/sample-cv.docx', import.meta.url);
export const extracted: Extraction = {
  facts: [
    { label: 'Name', category: 'identity', value: 'Lena Winter', evidence: 'Lena Winter', fields: [] },
    { label: 'Education', category: 'education', value: 'M.Sc. Computer Science completed', evidence: 'M.Sc. Computer Science 2024–Present', fields: [{ label: 'Degree', value: 'M.Sc. Computer Science' }, { label: 'Period', value: '2024–Present' }] },
    { label: 'Skills', category: 'skill', value: 'Python, SQL, data analysis', evidence: 'Python, SQL, data analysis', fields: [] },
    { label: 'Unsubstantiated claim', category: 'experience', value: 'Team lead', evidence: 'Managed a team of fifty people', fields: [] },
  ],
  tracks: [{ title: 'Data analyst', titleDe: 'Datenanalyst', keywords: ['data analyst', 'Datenanalyse'], reason: 'Builds on Python and SQL.', evidenceLabels: ['Skills'] }],
  questions: [],
};
export async function fakeConnection(dir: string) {
  await writeJson('credentials.json', {
    issuer, subject: 'local-test-account', client_id: 'test-client', ext_agent_host_id: 'urn:uuid:test',
    id_token: 'test-only', access_token: 'test-only', refresh_token: 'test-only', token_type: 'Bearer',
    scopes: ['chatgpt.tokens.use.direct'], expires_at: Date.now() + 3_600_000, model: 'test-model',
  }, dir);
}
const models = async () => [{ slug: 'test-model', display_name: 'Test Model', visibility: 'list' }];
test('DOCX import reads the actual text and rejects invalid or oversized uploads', async () => {
  const buffer = await readFile(fixturePath);
  const document = await readCv(buffer, 'sample-cv.docx');
  assert.match(document.text, /Lena Winter/);
  assert.match(document.text, /M.Sc. Computer Science 2024–Present/);
  await assert.rejects(() => readCv(Buffer.from('not a document'), 'bad.docx'));
  await assert.rejects(() => readCv(buffer, 'letter.pdf'));
  await assert.rejects(() => readCv(Buffer.alloc(5 * 1024 * 1024 + 1), 'large.docx'));
});
test('facts need review, nonmatching evidence is flagged and explicit student correction wins', async () => {
  const document = await readCv(await readFile(fixturePath), 'sample.docx');
  const profile = buildProfile(extracted, document, { degree: 'M.Sc.', status: 'in_progress', evidence: 'I am still studying' });
  assert.equal(profile.facts[0].status, 'pending');
  assert.equal(profile.facts[3].evidenceValid, false);
  assert.equal(profile.facts[1].value.includes('completed'), false);
  assert.match(profile.facts[1].value, /in progress/);
  assert.equal(profile.facts.at(-1)?.origin, 'confirmation');
  assert.equal(profile.facts.at(-1)?.status, 'accepted');
  assert.deepEqual(profile.tracks[0].evidenceFactIds, [profile.facts[2].id]);
  assert.equal(profile.facts[0].fields, undefined);
  assert.deepEqual(profile.facts[1].fields?.map(field => field.label), ['Degree', 'Period']);
  assert.equal(profile.tracks[0].titleDe, 'Datenanalyst');
  const display = factFields(profile.facts[1], profile.facts);
  assert.deepEqual(display.at(-1), { label: 'Status', value: 'In progress', confirmed: true });
  assert.equal(display.filter(field => field.label === 'Status').length, 1);
});
test('older facts display clean, structured fields grounded in their CV quote', () => {
  const base = { id: randomUUID(), originalValue: '', evidenceValid: true, origin: 'cv' as const, status: 'pending' as const };
  const confirmation = { ...base, id: randomUUID(), label: 'M.Sc. status', category: 'education' as const, value: 'In progress — still studying', evidence: 'still studying', origin: 'confirmation' as const, status: 'accepted' as const };
  const education = { ...base, label: "Master's studies", category: 'education' as const,
    value: 'M.Sc. Data Science — Machine Learning, TU Example; October 2023–present, in progress as explicitly confirmed.',
    evidence: 'M.Sc. Data Science — Machine Learning\tOct 2023 – Present\n\nTU Example, Germany' };
  assert.deepEqual(factFields(education, [education, confirmation]), [
    { label: 'Degree', value: 'M.Sc. Data Science' }, { label: 'Focus', value: 'Machine Learning' },
    { label: 'Institution', value: 'TU Example, Germany' }, { label: 'Period', value: 'Oct 2023 – Present' },
    { label: 'Status', value: 'In progress', confirmed: true },
  ]);
  const role = { ...base, label: 'Analyst role', category: 'experience' as const,
    value: 'Data Analyst, Example GmbH; July 2026–present as listed. Work includes reporting and dashboards.',
    evidence: 'Data Analyst\tJul 2026 – Present\n\nExample GmbH' };
  assert.deepEqual(factFields(role, [role]).map(field => field.value), ['Data Analyst', 'Example GmbH', 'Jul 2026 – Present', 'Work includes reporting and dashboards.']);
  assert.equal(cleanValue('C2, as stated in the CV.'), 'C2');
  assert.equal(cleanValue('Native.'), 'Native');
  assert.equal(cleanValue('PhD Biology, in progress as listed.'), 'PhD Biology, in progress');
  assert.equal(cleanValue('Enrollment was confirmed for 2025'), 'Enrollment was confirmed for 2025');
  assert.equal(cleanValue('Company has listed products'), 'Company has listed products');
  assert.equal(cleanValue('M.Sc.'), 'M.Sc.');
  assert.equal(cleanValue('Example Inc.'), 'Example Inc.');
  const otherDegree = { ...base, label: 'Earlier master', category: 'education' as const, value: 'Master of Arts History, completed 2019', evidence: 'Master of Arts History 2019' };
  assert.equal(factFields(otherDegree, [otherDegree, confirmation]).some(field => field.confirmed), false);
  assert.deepEqual(factFields({ ...role, origin: 'user', value: 'My own words.' }, [role]), [{ label: 'Analyst role', value: 'My own words.' }]);
  assert.deepEqual(quoteSegments('Title\tOct 2023 – Present\n\n  Org,   Germany '), [['Title', 'Oct 2023 – Present'], ['Org, Germany']]);
});
test('track names drop repeated employment prefixes and shared filters are shown once', () => {
  assert.deepEqual(trackNames({ title: 'Working Student — Data Engineering / Werkstudent Data Engineering' }), { name: 'Data Engineering', german: 'Werkstudent Data Engineering' });
  assert.deepEqual(trackNames({ title: 'Data engineering', titleDe: 'Werkstudent Data Engineering' }), { name: 'Data engineering', german: 'Werkstudent Data Engineering' });
  assert.deepEqual(trackNames({ title: 'Research', titleDe: ' ' }), { name: 'Research', german: undefined });
  assert.deepEqual(trackNames({ title: 'UI / UX design' }), { name: 'UI / UX design', german: undefined });
  assert.deepEqual(trackNames({ title: 'UI / UX design', titleDe: '' }), { name: 'UI / UX design', german: undefined });
  const track = { id: randomUUID(), title: 'A', keywords: ['a'], reason: 'r', evidenceFactIds: [], enabled: true, locations: ['Germany'], languages: ['English' as const], employmentTypes: ['Job' as const, 'Working student' as const] };
  assert.equal(sharedTrackFilters([track, { ...track, id: randomUUID() }]), 'Job · Working student · Germany');
  assert.equal(sharedTrackFilters([track, { ...track, id: randomUUID(), locations: ['Berlin'] }]), undefined);
});
test('accepted versions remain immutable and stale or incomplete reviews cannot overwrite them', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'job-db-test-'));
  let database = new WorkspaceDatabase(dir);
  try {
    const document = await readCv(await readFile(fixturePath), 'sample.docx');
    const profile = buildProfile(extracted, document);
    database.addDocument(document, await readFile(fixturePath)); database.saveDraft(profile);
    assert.throws(() => database.acceptDraft(profile.id, 0), /Review or exclude/);
    const reviewed = { ...profile, revision: 1, facts: profile.facts.map(fact => ({ ...fact, status: 'accepted' as const })) };
    database.saveDraft(reviewed, 0); database.acceptDraft(profile.id, 1);
    database.saveDraft({ ...reviewed, revision: 2, facts: reviewed.facts.map(fact => ({ ...fact, value: 'Changed after acceptance' })) }, 1);
    assert.equal(database.accepted()?.facts[0].value, 'Lena Winter');
    assert.throws(() => database.saveDraft(reviewed, 1), /another tab/);
    database.close(); database = new WorkspaceDatabase(dir);
    assert.equal(database.document()?.filename, 'sample.docx');
    assert.equal(database.accepted()?.revision, 1);
    assert.equal(database.draft()?.revision, 2);
    assert.equal((await stat(join(dir, 'workspace.sqlite'))).mode & 0o077, 0);
  } finally { database.close(); await rm(dir, { recursive: true }); }
});
test('failed or cancelled analysis never saves a partial result or replaces an existing draft', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'job-run-test-'));
  await fakeConnection(dir);
  const service = new WorkspaceService(dir, async () => { throw new Error('private provider diagnostic containing CV data'); }, models);
  try {
    const document = await service.importCv(await readFile(fixturePath), 'sample.docx');
    const previous = buildProfile(extracted, document); service.database.saveDraft(previous);
    await service.startAnalysis(); await service.waitForAnalysis();
    assert.equal(service.database.latestRun()?.status, 'failed');
    assert.doesNotMatch(JSON.stringify(service.database.latestRun()), /private provider diagnostic/);
    assert.equal(service.database.draft()?.id, previous.id);
  } finally { await service.close(); await rm(dir, { recursive: true }); }
});
test('analysis rejects overlap; cancellation and restart preserve honest run state', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'job-cancel-test-'));
  await fakeConnection(dir);
  const service = new WorkspaceService(dir, async ({ signal }) => new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new Error('cancelled')); return; }
    signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
  }), models);
  try {
    const document = await service.importCv(await readFile(fixturePath), 'sample.docx');
    await service.startAnalysis();
    await assert.rejects(() => service.startAnalysis(), /already running/);
    await assert.rejects(() => service.importCv(Buffer.from('anything'), 'other.docx'), /cancel/);
    service.cancelAnalysis(); await service.waitForAnalysis();
    assert.equal(service.database.latestRun()?.status, 'cancelled');
    assert.equal(service.database.draft(), undefined);
    service.database.saveRun({ id: randomUUID(), documentId: document.id, status: 'running', stage: 'analyzing', model: 'test-model', createdAt: new Date().toISOString(), events: [] });
  } finally { await service.close(); }
  const reopened = new WorkspaceDatabase(dir);
  assert.equal(reopened.latestRun()?.status, 'failed');
  assert.match(reopened.latestRun()!.error!, /interrupted/);
  reopened.close(); await rm(dir, { recursive: true });
});
test('answers to review questions become confirmed facts; dismissed questions leave no fact', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'job-answer-test-'));
  const service = new WorkspaceService(dir);
  try {
    const document = await service.importCv(await readFile(fixturePath), 'sample.docx');
    const profile = buildProfile({ ...extracted, questions: ['Which weekly hours suit you?', 'Do you drive?'] }, document);
    service.database.saveDraft(profile);
    const answered = service.answerQuestion({ id: profile.id, revision: 0, question: 'Which weekly hours suit you?', answer: ' 20 hours ' });
    const fact = answered.facts.at(-1)!;
    assert.deepEqual([fact.label, fact.category, fact.value, fact.evidence, fact.origin, fact.status], ['Which weekly hours suit you?', 'answer', '20 hours', '20 hours', 'confirmation', 'accepted']);
    assert.deepEqual(answered.questions, ['Do you drive?']);
    assert.throws(() => service.answerQuestion({ id: profile.id, revision: 0, question: 'Do you drive?', answer: 'Yes' }), /another tab/);
    assert.throws(() => service.answerQuestion({ id: profile.id, revision: 1, question: 'Which weekly hours suit you?', answer: '10' }), /already answered/);
    const dismissed = service.answerQuestion({ id: profile.id, revision: 1, question: 'Do you drive?', answer: '' });
    assert.equal(dismissed.facts.length, answered.facts.length); assert.deepEqual(dismissed.questions, []);
    const edited = service.updateDraft({ ...dismissed, facts: dismissed.facts.map(item => item.id === fact.id ? { ...item, value: '15 hours' } : item) }).facts.at(-1)!;
    assert.deepEqual([edited.value, edited.evidence, edited.origin], ['15 hours', '15 hours', 'confirmation']);
  } finally { await service.close(); await rm(dir, { recursive: true }); }
});
test('setup steps are done only when their work is done, and track edits keep the profile accepted', async () => {
  const document = await readCv(await readFile(fixturePath), 'sample.docx');
  const draft = buildProfile(extracted, document);
  assert.deepEqual(setupProgress({ document }), { imported: false, pending: 0, reviewed: false, profileAccepted: false, draftTracks: 0, tracksReady: false });
  assert.deepEqual(setupProgress({ document, draft }), { imported: true, pending: 4, reviewed: false, profileAccepted: false, draftTracks: 1, tracksReady: false });
  assert.equal(setupProgress({ document: { ...document, id: randomUUID() }, draft }).imported, false);
  const accepted = { ...draft, facts: draft.facts.map(fact => ({ ...fact, status: 'accepted' as const })) };
  const approved = { ...accepted, revision: 2, tracks: accepted.tracks.map(track => ({ ...track, approved: true })) };
  assert.deepEqual(setupProgress({ document, draft: approved, accepted }), { imported: true, pending: 0, reviewed: true, profileAccepted: true, draftTracks: 0, tracksReady: true });
  assert.equal(setupProgress({ document, draft: { ...approved, facts: approved.facts.map(fact => ({ ...fact, value: 'Changed' })) }, accepted }).profileAccepted, false);
  assert.deepEqual(draft.facts.map(isUnsupported), [false, false, false, true]);
  assert.equal(isUnsupported({ ...draft.facts[3], origin: 'user' }), true);
});
test('confirming one fact leaves untouched model claims marked as unsupported; accepted versions carry no stale tracks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'job-trim-test-'));
  const service = new WorkspaceService(dir);
  try {
    const document = await service.importCv(await readFile(fixturePath), 'sample.docx');
    const profile = buildProfile({ ...extracted, facts: extracted.facts.map(fact => ({ ...fact, value: `${fact.value} ` })) }, document);
    service.database.saveDraft(profile);
    const saved = service.updateDraft({ ...profile, facts: profile.facts.map((fact, index) => index ? fact : { ...fact, status: 'accepted' }) });
    assert.deepEqual(saved.facts.map(fact => fact.origin), ['cv', 'cv', 'cv', 'cv']); assert.equal(isUnsupported(saved.facts[3]), true);
    const reviewed = service.updateDraft({ ...saved, facts: saved.facts.map(fact => ({ ...fact, status: 'accepted' })) });
    service.database.acceptDraft(reviewed.id, reviewed.revision);
    assert.deepEqual(service.database.accepted()?.tracks, []);
    assert.equal(setupProgress(await service.snapshot()).profileAccepted, true);
  } finally { await service.close(); await rm(dir, { recursive: true }); }
});
