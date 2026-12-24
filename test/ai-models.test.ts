import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { createAsk, refusal } from '../src/ai.ts';
import { findModel, recommended, resolvePart, unavailableNote } from '../src/ai-parts.ts';
import type { Extraction } from '../src/domain.ts';
import { aiParts, type AiModelsView, type CatalogModel } from '../src/jobs/types.ts';
import { AiModels } from '../src/models.ts';
import type { extractProfile } from '../src/profile.ts';
import { createWorkspaceApp } from '../src/server.ts';
import { issuer, type CredentialStore } from '../src/siwc.ts';
import { writeJson } from '../src/storage.ts';
import { WorkspaceService } from '../src/workspace.ts';

const listed = (...models: [slug: string, name?: string][]) => models.map(([slug, name]) => ({ slug, display_name: name ?? slug, visibility: 'list' }));
const catalog: CatalogModel[] = [{ slug: 'gpt-6.1-sol', name: 'GPT-6.1 Sol' }, { slug: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' }, { slug: 'gpt-6.1-terra', name: 'GPT-6.1 Terra' }];
const account = listed(...catalog.map(({ slug, name }) => [slug, name] as [string, string]));
async function workspace(t: TestContext, options: { connected?: boolean; analyze?: typeof extractProfile } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'karva-models-test-')), site = { count: 0, models: account as typeof account | undefined };
  const connect = () => writeJson('credentials.json', { issuer, subject: 'models-test', client_id: 'test-client', ext_agent_host_id: 'urn:uuid:test', id_token: 'test-only', access_token: 'test-only', refresh_token: 'test-only', token_type: 'Bearer', scopes: ['chatgpt.tokens.use.direct'], expires_at: Date.now() + 3_600_000, model: 'gpt-6.1-sol' }, dir);
  if (options.connected !== false) await connect();
  const list = async () => { site.count++; if (!site.models) throw new Error('Model discovery failed (HTTP 503).'); return site.models; };
  const service = new WorkspaceService(dir, options.analyze, list);
  t.after(async () => { await service.close().catch(() => {}); await rm(dir, { recursive: true, force: true }); });
  return { dir, service, site, connect, list };
}

test('a recommendation finds its model in many spellings and never a similar one', () => {
  const find = (name: string, ...models: [string, string?][]) => findModel(name, models.map(([slug, display]) => ({ slug, name: display ?? slug })))?.slug;
  for (const slug of ['gpt-6.2-sol', 'gpt-6-2-sol', 'GPT_6.2_Sol', 'gpt6.2sol', 'gpt-6.2-sol-2026-11-05', 'gpt-6.2-sol-latest', 'openai/gpt-6.2-sol']) assert.equal(find('GPT-6.2 Sol', ['gpt-6.1-sol'], [slug]), slug);
  assert.equal(find('GPT-6.2 Sol', ['sol-next', 'GPT‑6.2 Sol']), 'sol-next');
  for (const slug of ['gpt-6.1-sol', 'gpt-6.2-terra', 'gpt-6.2-sol-mini', 'gpt-6-sol', 'gpt-2.6-sol', 'gpt-6.2', 'gpt-6.2-sol-pro', 'gpt-6.2.1-sol']) assert.equal(find('GPT-6.2 Sol', [slug]), undefined, slug);
  assert.equal(find('GPT-6.2 Sol', ['gpt-6.2-sol-2026-10-01'], ['gpt-6.2-sol-2026-11-05']), 'gpt-6.2-sol-2026-11-05');
  assert.equal(find('GPT-6.2 Sol', ['gpt-6.2-sol-2026-11-05'], ['gpt-6.2-sol']), 'gpt-6.2-sol');
});
test('parts follow the recommendation, a choice or the main model', () => {
  const used = (choices: Parameters<typeof resolvePart>[1]['choices'], models: CatalogModel[] | undefined = catalog) => aiParts.map(part => { const { model, thinking } = resolvePart(part, { main: 'gpt-6.1-sol', catalog: models, choices }); return `${model} ${thinking}`; });
  assert.deepEqual(used({}), ['gpt-6.2-sol high', 'gpt-6.1-terra medium', 'gpt-6.1-terra medium', 'gpt-6.2-sol high', 'gpt-6.1-terra high']);
  assert.notEqual(recommended.write.name, recommended.check.name);
  assert.deepEqual(used({ cv: { model: '', thinking: 'low' }, scout: { model: 'gpt-6.2-sol', thinking: 'auto' } }).slice(0, 3), ['gpt-6.1-sol low', 'gpt-6.1-terra medium', 'gpt-6.2-sol auto']);
  // A level meant for another model is not sent to the main model.
  assert.deepEqual(new Set(used({}, [catalog[0]])), new Set(['gpt-6.1-sol auto']));
  assert.deepEqual(new Set(used({}, [])), new Set(['gpt-6.1-sol auto']));
  const gone = resolvePart('write', { main: 'gpt-6.1-sol', catalog, choices: { write: { model: 'gpt-5-old', thinking: 'high' } } });
  assert.deepEqual(gone, { model: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', thinking: 'auto', missing: 'gpt-5-old', chosen: true });
  assert.match(unavailableNote('write', gone)!, /gpt-5-old is not available.*“Writer” used your main model/);
  assert.equal(unavailableNote('write', resolvePart('write', { main: 'gpt-6.1-sol', catalog: [], choices: {} })), undefined);
});

test('the thinking level reaches the request of an unknown model, and Automatic sends none', async () => {
  const real = globalThis.fetch, bodies: Record<string, any>[] = [];
  globalThis.fetch = (async (_url: unknown, init: RequestInit) => { bodies.push(JSON.parse(String(init.body))); return new Response('{"error":{"message":"private words"}}', { status: 400 }); }) as typeof fetch;
  const store = { current: async () => ({ access_token: 'fixture' }) } as unknown as CredentialStore, signal = new AbortController().signal;
  const failures: unknown[] = [];
  try {
    for (const [model, thinking] of [['unknown-model', 'high'], ['gpt-6.2-sol', 'medium'], ['unknown-model', 'low'], ['unknown-model', 'auto']] as const)
      await createAsk(model, store, thinking)({ schema: z.object({ city: z.string() }), system: 'S', prompt: 'P', signal, webSearch: true }).catch(error => failures.push(error));
  } finally { globalThis.fetch = real; }
  assert.deepEqual(bodies.map(body => [body.model, body.reasoning]), [['unknown-model', { effort: 'high' }], ['gpt-6.2-sol', { effort: 'medium' }], ['unknown-model', { effort: 'low' }], ['unknown-model', undefined]]);
  assert.deepEqual(bodies.map(body => [body.store, body.stream, body.input[0].role]), Array(4).fill([false, true, 'developer']));
  // One request each: a refusal is reported, not tried again.
  assert.equal(failures.length, 4);
  const refused = refusal(failures[0], 'check', { model: 'unknown-model', name: 'Unknown Model', thinking: 'high', chosen: false })!;
  assert.equal(refused.message, 'ChatGPT refused the request for “Checker” (HTTP 400). Unknown Model may not support the thinking level “High”. Choose “Automatic” or another model in Settings under “AI models”.');
  assert.doesNotMatch(refusal(failures[3], 'scout', { model: 'm', name: 'M', thinking: 'auto', chosen: false })!.message, /thinking level/);
  assert.equal(refusal(new Error('ChatGPT inference failed (HTTP 429).'), 'check', { model: 'm', name: 'M', thinking: 'high', chosen: false }), undefined);
});

test('the list of models is cached, survives a restart and an outage, and goes with the account', async t => {
  const { dir, service, site, connect, list } = await workspace(t);
  let now = Date.now();
  const models = new AiModels(dir, service.database, list, () => now), sizes = async () => [(await models.current())?.catalog?.length, site.count];
  assert.deepEqual(await Promise.all([models.current(), models.current()]).then(all => all.map(setup => setup?.catalog?.length)), [3, 3]);
  assert.equal(site.count, 1);
  now += 23 * 3_600_000;
  assert.deepEqual(await sizes(), [3, 1]);
  assert.equal((await new AiModels(dir, service.database, list, () => now).current())?.catalog?.length, 3);
  assert.equal(site.count, 1);
  // Settings shows the current list, and an outage keeps the old one.
  await models.view(); assert.equal(site.count, 2);
  now += 25 * 3_600_000; site.models = undefined;
  assert.deepEqual([await sizes(), await sizes()], [[3, 3], [3, 3]]);
  assert.match((await models.view()).problem!, /could not read the list/);
  models.forget();
  assert.deepEqual([await sizes(), await sizes()], [[undefined, 5], [undefined, 5]]);
  site.models = account; now += 11 * 60_000;
  assert.deepEqual(await sizes(), [3, 6]);
  await service.disconnect();
  assert.equal(await service.models.current(), undefined);
  assert.deepEqual(await service.models.view(), { choices: {}, catalog: [] });
  await connect(); site.models = [account[0]];
  assert.equal((await service.models.current())?.catalog?.length, 1);
});

test('choices are saved through the protected route, only from the account’s list', async t => {
  const { dir, service, site } = await workspace(t), app = await createWorkspaceApp({ dir, service });
  try {
    assert.equal((await fetch(`${app.origin}/api/ai-models`)).status, 401);
    const cookie = (await fetch(app.launchUrl, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0];
    const put = (choices: unknown, origin = app.origin) => fetch(`${app.origin}/api/ai-models`, { method: 'PUT', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify({ choices }) });
    const view = async () => await (await fetch(`${app.origin}/api/ai-models`, { headers: { cookie } })).json() as AiModelsView;
    assert.deepEqual(await view(), { choices: {}, catalog });
    assert.equal((await put({}, 'https://example.org')).status, 403);
    for (const bad of [{ check: { model: 'gpt-7-invented', thinking: 'high' } }, { check: { model: 'gpt-6.1-sol', thinking: 'xhigh' } }, { check: { model: 'gpt-6.1-sol', thinking: 'max' } }, { other: { model: '', thinking: 'low' } }, { check: { model: '' } }]) assert.equal((await put(bad)).status, 400);
    const choices = { check: { model: 'gpt-6.1-sol', thinking: 'low' }, scout: { model: '', thinking: 'auto' } };
    assert.deepEqual((await (await put(choices)).json() as AiModelsView).choices, choices);
    assert.deepEqual((await view()).choices, choices);
    assert.doesNotMatch(await readFile(join(dir, 'credentials.json'), 'utf8'), /thinking/);
    // A model that disappeared can stay while something else changes.
    site.models = account.slice(1); service.models.expire();
    assert.equal((await put({ ...choices, scout: { model: '', thinking: 'high' } })).status, 200);
    assert.equal((await put({ ...choices, match: { model: 'gpt-6.1-sol', thinking: 'low' } })).status, 200);
    assert.deepEqual((await (await put({})).json() as AiModelsView).choices, {});
    assert.equal((await put({ match: { model: 'gpt-6.1-sol', thinking: 'low' } })).status, 400);
    // The main model keeps its own route.
    const main = (model: string) => fetch(`${app.origin}/api/model`, { method: 'POST', headers: { cookie, origin: app.origin, 'content-type': 'application/json' }, body: JSON.stringify({ model }) });
    assert.deepEqual([(await main('gpt-6.2-sol')).status, (await main('gpt-7-invented')).status], [200, 400]);
    assert.equal((await service.models.current())?.main, 'gpt-6.2-sol');
  } finally { await app.close(); }
});

test('the CV reader uses its own model and level, and names itself when ChatGPT refuses', async t => {
  const extraction: Extraction = { facts: [{ label: 'Name', category: 'identity', value: 'Lena Winter', evidence: 'Lena Winter', fields: [] }], tracks: [{ title: 'Research', titleDe: 'Forschung', keywords: ['research'], reason: 'x', evidenceLabels: ['Name'] }], questions: [] };
  const asked: string[] = []; let refuse = false;
  const { service } = await workspace(t, { analyze: async ({ model, thinking }) => { asked.push(`${model} ${thinking}`); if (refuse) throw Object.assign(new Error('wrapped'), { cause: new Error('ChatGPT inference failed (HTTP 400). private words') }); return extraction; } });
  await service.importCv(await readFile(new URL('./fixtures/sample-cv.docx', import.meta.url)), 'sample.docx');
  const read = async () => { await service.startAnalysis(); await service.waitForAnalysis(); return service.database.latestRun()!; };
  const first = await read();
  assert.deepEqual([first.status, first.model], ['completed', 'gpt-6.2-sol']);
  refuse = true;
  const refused = await read();
  assert.equal(refused.status, 'failed');
  assert.match(refused.error!, /“CV reader” \(HTTP 400\)\. GPT-6\.2 Sol may not support the thinking level “High”/);
  assert.doesNotMatch(JSON.stringify(refused), /private words/);
  assert.deepEqual(asked, ['gpt-6.2-sol high', 'gpt-6.2-sol high']);
});

test('an answer that was asked for before a new sign-in is not kept', async t => {
  const { dir, service } = await workspace(t), waiting: ((slugs: string) => void)[] = [];
  const models = new AiModels(dir, service.database, () => new Promise(done => { waiting.push(slug => done(listed([slug]))); }));
  const until = async (count: number) => { while (waiting.length < count) await new Promise(done => setTimeout(done, 1)); };
  const before = models.current(); await until(1);
  models.expire();
  const after = models.current(); await until(2);
  waiting[1]!('model-b'); waiting[0]!('model-a');
  assert.deepEqual((await after)?.catalog?.map(model => model.slug), ['model-b']); await before;
  assert.deepEqual((await models.current())?.catalog?.map(model => model.slug), ['model-b']);
  assert.equal(waiting.length, 2);
});

test('a CV imported while the list of models loads is the one that is read', async t => {
  const read: string[] = []; let answer!: () => void;
  const { service, dir } = await workspace(t, { analyze: async ({ document }) => { read.push(document.filename); throw new Error('stop here'); } });
  Object.assign(service, { models: new AiModels(dir, service.database, () => new Promise(done => { answer = () => done(account); })) });
  const cv = await readFile(new URL('./fixtures/sample-cv.docx', import.meta.url));
  await service.importCv(cv, 'old.docx');
  const starting = service.startAnalysis();
  while (!answer) await new Promise(done => setTimeout(done, 1));
  const { id } = await service.importCv(cv, 'new.docx'); answer();
  assert.equal((await starting).documentId, id); await service.waitForAnalysis();
  assert.deepEqual(read, ['new.docx']);
});
