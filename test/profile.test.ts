import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readCv } from '../src/documents.ts';
import { buildProfile } from '../src/profile.ts';
import { WorkspaceDatabase } from '../src/database.ts';
import { WorkspaceService } from '../src/workspace.ts';
import { writeJson } from '../src/storage.ts';
import { issuer } from '../src/siwc.ts';
import type { Extraction } from '../src/domain.ts';

export const fixturePath = new URL('./fixtures/sample-cv.docx', import.meta.url);
export const extracted: Extraction = {
  facts: [
    { label: 'Name', category: 'identity', value: 'Lena Winter', evidence: 'Lena Winter' },
    { label: 'Education', category: 'education', value: 'M.Sc. Computer Science completed', evidence: 'M.Sc. Computer Science 2024–Present' },
    { label: 'Skills', category: 'skill', value: 'Python, SQL, data analysis', evidence: 'Python, SQL, data analysis' },
    { label: 'Unsubstantiated claim', category: 'experience', value: 'Team lead', evidence: 'Managed a team of fifty people' },
  ],
  tracks: [{ title: 'Data analyst', keywords: ['data analyst', 'Datenanalyse'], reason: 'Builds on Python and SQL.', evidenceLabels: ['Skills'] }],
  questions: [],
};
export async function fakeConnection(dir: string) {
  await writeJson('credentials.json', {
    issuer, subject: 'local-test-account', client_id: 'test-client', ext_agent_host_id: 'urn:uuid:test',
    id_token: 'test-only', access_token: 'test-only', refresh_token: 'test-only', token_type: 'Bearer',
    scopes: ['chatgpt.tokens.use.direct'], expires_at: Date.now() + 3_600_000, model: 'test-model',
  }, dir);
}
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
  const service = new WorkspaceService(dir, async () => { throw new Error('private provider diagnostic containing CV data'); });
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
  }));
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
