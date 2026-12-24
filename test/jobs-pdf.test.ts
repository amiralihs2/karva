import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { holdsText, PdfMaker } from '../src/jobs/pdf.ts';
import { fakeWord } from './fake-word.ts';

const docx = await readFile(new URL('./fixtures/sample-cv.docx', import.meta.url));
async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'karva-pdf-test-')), word = fakeWord(), maker = new PdfMaker(dir, word.options);
  t.after(async () => { await maker.close(); await rm(dir, { recursive: true, force: true }); });
  const make = (more: object = {}) => maker.make({ id, revision: 1, kind: 'cv', docx, expected: ['Python, SQL, data analysis'], ...more });
  const id = randomUUID();
  return { dir, ...word, maker, make, id, left: () => readdir(join(dir, 'pdf', 'word')), finished: async () => (await readdir(join(dir, 'pdf'))).filter(name => name.endsWith('.pdf')) };
}

test('a PDF is made once, kept private, and nothing else stays behind', async t => {
  const { dir, state, maker, make, id, left, finished } = await setup(t);
  const [first, second] = await Promise.all([make(), make()]);
  assert.ok(first.equals(second));
  assert.deepEqual(state.calls, ['open', 'save', 'read', 'close']);
  assert.deepEqual([await left(), await finished(), state.running, state.quits], [[], [`${id}.1.cv.2.pdf`], false, 1]);
  assert.equal((await stat(join(dir, 'pdf', `${id}.1.cv.2.pdf`))).mode & 0o777, 0o600);
  assert.equal((await stat(join(dir, 'pdf'))).mode & 0o777, 0o700);
  assert.equal(await maker.pages(id, 1), undefined);
  await make({ kind: 'letter' });
  assert.deepEqual([await maker.pages(id, 1), await maker.pages(id, 2)], [{ cvPages: 2, letterPages: 2 }, undefined]);
  // A damaged file is made again.
  await writeFile(join(dir, 'pdf', `${id}.1.cv.2.pdf`), 'broken');
  assert.equal((await make()).subarray(0, 5).toString(), '%PDF-');
  await maker.prune(other => other !== id);
  assert.deepEqual(await finished(), []);
});
test('other documents of the user stay open, and so does a Word the user started', async t => {
  const { state, make } = await setup(t);
  Object.assign(state, { running: true, documents: ['thesis.docx'] });
  await Promise.all([make(), make({ revision: 2 }), make({ kind: 'letter' })]);
  assert.deepEqual([state.documents, state.running, state.quits, state.most], [['thesis.docx'], true, 0, 1]);
  // Karva started Word, but the user opened a document in it meanwhile.
  Object.assign(state, { running: false, documents: [], hold: Promise.resolve().then(() => { state.documents.push('new.docx'); }) });
  await make({ revision: 3 });
  assert.deepEqual([state.documents, state.running, state.quits], [['new.docx'], true, 0]);
});
test('every problem says what to do and leaves nothing behind', async t => {
  const { state, make, left, finished } = await setup(t);
  for (const [change, message] of [
    [{ fail: 'execution error: Not authorized to send Apple events to Microsoft Word. (-1743)' }, /Privacy & Security → Automation/], [{ fail: 'timed out ' }, /Grant Access/], [{ fail: 'AppleEvent timed out. (-1712)' }, /Grant Access/],
    [{ fail: '/private/secret/path (-50)' }, /^Error: Word could not make the PDF(?!.*secret)/], [{ content: 'not a PDF at all'.repeat(20) }, /not complete/], [{ text: '' }, /not complete/], [{ text: 'Another person with a completely different text on the page.' }, /not complete/], [{ installed: false }, /not installed/],
  ] as const) {
    Object.assign(state, { fail: undefined, content: undefined, text: undefined, installed: true }, change);
    await assert.rejects(make, error => { assert.match(String(error), message); return true; });
    assert.deepEqual([await left(), await finished(), state.documents, state.running], [[], [], [], false], String(message));
  }
  // Word was showing a question, so its document is closed before the next try.
  Object.assign(state, { fail: 'timed out ', installed: true, stuck: true });
  await assert.rejects(make, /Grant Access/);
  assert.equal(state.documents.length, 1);
  Object.assign(state, { fail: undefined, stuck: false });
  await make();
  assert.deepEqual([state.documents, state.running, state.quits > 0], [[], false, true]);
});
test('a Word that waits for an answer comes to the front', async t => {
  const { dir, state, options, id } = await setup(t), maker = new PdfMaker(dir, { ...options, patience: 5 });
  state.hold = new Promise(done => setTimeout(done, 60));
  await maker.make({ id, revision: 1, kind: 'cv', docx, expected: [] });
  assert.deepEqual(state.calls, ['open', 'save', 'show', 'read', 'close']);
});
test('a Word that Karva has to start first gets more time before it comes to the front', async t => {
  const { dir, state, options, id } = await setup(t), maker = new PdfMaker(dir, { ...options, patience: 200 }), wait = () => new Promise<void>(done => setTimeout(done, 320));
  state.hold = wait();
  await maker.make({ id, revision: 1, kind: 'cv', docx, expected: [] });
  assert.deepEqual([state.calls.includes('show'), state.running], [false, false]);
  Object.assign(state, { running: true, hold: wait() });
  await maker.make({ id, revision: 2, kind: 'cv', docx, expected: [] });
  assert.ok(state.calls.includes('show'));
});
test('closing Karva ends the work and closes the document; without Word nothing starts', async t => {
  const { state, make, maker, left, options } = await setup(t);
  let release = () => {};
  state.hold = new Promise(done => { release = done; });
  const running = assert.rejects(make(), /closing/), waiting = assert.rejects(make({ revision: 2 }), /closing/);
  while (!state.calls.includes('save')) await new Promise(done => setTimeout(done, 2));
  const closed = maker.close(); release();
  await Promise.all([closed, running, waiting]);
  assert.deepEqual([state.documents, state.running, await left()], [[], false, []]);
  const stuck = new PdfMaker(await mkdtemp(join(tmpdir(), 'karva-pdf-test-')), options);
  Object.assign(state, { hold: undefined, stuck: true });
  await stuck.make({ id: randomUUID(), revision: 1, kind: 'cv', docx, expected: [] });
  assert.equal(state.documents.length, 1);
  state.stuck = false; await stuck.close();
  assert.deepEqual([state.documents, state.running], [[], false]);
  const ready = (platform: string, installed: boolean) => new PdfMaker('/nowhere', { platform, installed: () => installed }).ready;
  assert.deepEqual([ready('darwin', true), ready('darwin', false), ready('win32', true)], [true, false, false]);
});
test('the text of the changes is found although a PDF breaks lines, words and pages', () => {
  const text = 'Built weekly reports in Power BI and explained the workflow to the department';
  assert.ok(holdsText('Lena Winter\nBuilt weekly re-\nports in Power BI and explained the workﬂow\nPage 1 of 2\nto the department', [text]));
  assert.equal(holdsText('Lena Winter, Built weekly things in Power BI for a completely other group of people', [text]), false);
  assert.equal(holdsText('', []), false);
});
