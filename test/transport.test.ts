import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { createAsk, safeAiError } from '../src/ai.ts';
import type { CredentialStore } from '../src/siwc.ts';
import { createSiwcFetch, prepareSiwcRequest, requireCompletedStream } from '../src/transport.ts';

const stream = (events: unknown[]) => new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')).body!;

test('SIWC request omits unsupported sampling/budget fields and preserves developer context', () => {
  const body = prepareSiwcRequest({ stream: true, store: true, temperature: 1, max_output_tokens: 99, safety_identifier: 'fixture', input: [{ role: 'system', content: 'Instructions' }] });
  assert.equal(body.store, false);
  assert.equal(body.temperature, undefined);
  assert.equal(body.max_output_tokens, undefined);
  assert.equal(body.safety_identifier, undefined);
  assert.equal((body.input as { role: string }[])[0].role, 'developer');
});

test('non-streaming calls and server-side conversation references fail explicitly', () => {
  assert.throws(() => prepareSiwcRequest({ stream: false, input: [] }), /non-streaming/);
  assert.throws(() => prepareSiwcRequest({ stream: true, previous_response_id: 'resp_old', input: [] }), /full context/);
});

test('custom functions are namespaced and unsupported hosted tools are rejected', () => {
  const body = prepareSiwcRequest({ stream: true, input: [], tools: [{ type: 'function', name: 'probe_status', parameters: { type: 'object' } }] });
  assert.equal((body.tools as { type: string }[])[0].type, 'namespace');
  assert.throws(() => prepareSiwcRequest({ stream: true, input: [], tools: [{ type: 'file_search' }] }), /unsupported/);
});

test('complete streams pass; partial and quota-failed streams are not accepted', async () => {
  const passed = await new Response(requireCompletedStream(stream([{ type: 'response.completed' }]))).text();
  assert.match(passed, /response.completed/);
  await assert.rejects(new Response(requireCompletedStream(stream([{ type: 'response.output_text.delta', delta: 'partial' }]))).text(), /without response.completed/);
  await assert.rejects(new Response(requireCompletedStream(stream([{ type: 'response.failed', response: { error: { code: 'subscription_sharing_usage_limit_exceeded' } } }]))).text(), /usage_limit_exceeded/);
});

test('transport replaces auth and never permits alternative hosts or paid-key leakage', async () => {
  let calls = 0;
  const transport = createSiwcFetch(async () => 'fixture-siwc-token', async (_url, init) => {
    calls++;
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('authorization'), 'Bearer fixture-siwc-token');
    assert.equal(headers.get('openai-project'), null);
    return new Response(stream([{ type: 'response.completed' }]), { headers: { 'content-type': 'text/event-stream' } });
  });
  const init = { method: 'POST', body: JSON.stringify({ stream: true, input: [] }), headers: { authorization: 'Bearer wrong-key', 'openai-project': 'wrong-project' } };
  await assert.rejects(transport('https://example.com/v1/responses', init), /official Responses/);
  assert.equal(calls, 0);
  const result = await transport('https://api.openai.com/v1/responses', init);
  await result.text();
  assert.equal(calls, 1);
});

test('missing upstream content type is accepted only when the wire contains a completed SSE response', async () => {
  const init = { method: 'POST', body: JSON.stringify({ stream: true, input: [] }) };
  const valid = createSiwcFetch(async () => 'fixture', async () => new Response(stream([{ type: 'response.completed' }])));
  const response = await valid('https://api.openai.com/v1/responses', init);
  assert.equal(response.headers.get('content-type'), 'text/event-stream');
  await response.text();
  const invalid = createSiwcFetch(async () => 'fixture', async () => new Response(new TextEncoder().encode('{"status":"completed"}')));
  const rejected = await invalid('https://api.openai.com/v1/responses', init);
  await assert.rejects(rejected.text(), /without response.completed/);
});

// ---- The real request path with invented server events ----

const say = (index: number, text: string, phase?: string) => {
  const item = (status: string, content: unknown[]) => ({ id: `msg_${index}`, type: 'message', status, content, role: 'assistant', ...(phase ? { phase } : {}) });
  return [
    { type: 'response.output_item.added', output_index: index, item: item('in_progress', []) },
    ...text.match(/[\s\S]{1,9}/g)!.map(delta => ({ type: 'response.output_text.delta', item_id: `msg_${index}`, output_index: index, content_index: 0, delta, logprobs: [] })),
    { type: 'response.output_item.done', output_index: index, item: item('completed', [{ type: 'output_text', annotations: [], logprobs: [], text }]) },
  ];
};
const search = (index: number, action: unknown) => [
  { type: 'response.output_item.added', output_index: index, item: { id: `ws_${index}`, type: 'web_search_call', status: 'in_progress', action } },
  { type: 'response.output_item.done', output_index: index, item: { id: `ws_${index}`, type: 'web_search_call', status: 'completed', action } },
];
const created = { type: 'response.created', response: { id: 'resp_1', object: 'response', created_at: 1766500000, status: 'in_progress', model: 'fixture', output: [] } };
const completed = { type: 'response.completed', response: { ...created.response, status: 'completed', incomplete_details: null, usage: { input_tokens: 1, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 2 } } };
async function askWith(answer: () => Response) {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => answer()) as typeof fetch;
  const store = { current: async () => ({ access_token: 'fixture' }) } as unknown as CredentialStore;
  try { return await createAsk('fixture', store)({ schema: z.object({ city: z.string() }), system: 'S', prompt: 'P', signal: new AbortController().signal, webSearch: true }); }
  finally { globalThis.fetch = real; }
}
const events = (...list: unknown[]) => () => new Response(stream([created, ...list]), { headers: { 'content-type': 'text/event-stream' } });
const failure = (promise: Promise<unknown>) => promise.then(() => assert.fail('must fail'), (error: unknown) => error);

test('the last answer counts when the model talks first or answers twice', async () => {
  const answer = JSON.stringify({ city: 'Fürth' }), other = JSON.stringify({ city: 'Ulm' });
  assert.deepEqual(await askWith(events(...say(0, 'I will search the web first.', 'commentary'), ...search(1, { type: 'search', query: 'q', sources: [{ type: 'url', url: 'https://example.org/list' }] }), ...say(2, answer, 'final_answer'), completed)), { value: { city: 'Fürth' }, sources: ['https://example.org/list'] });
  assert.equal((await askWith(events(...say(0, other), ...say(1, answer), completed))).value.city, 'Fürth');
  assert.equal((await askWith(events(...say(0, answer, 'final_answer'), ...say(1, 'That is all.', 'commentary'), completed))).value.city, 'Fürth');
  assert.match(safeAiError(await failure(askWith(events(...say(0, 'No JSON, HTTP 429'), completed)))), /did not return a complete answer/, 'words of the model are never read as a status');
});

test('a page the model opened itself is a source', async () => {
  const { sources } = await askWith(events(...search(0, { type: 'open_page', url: 'https://example.org/careers' }), ...search(1, { type: 'open_page', url: null }), ...say(2, '{"city":"Ulm"}'), completed));
  assert.deepEqual(sources, ['https://example.org/careers']);
});

test('a plan limit is recognised before, inside and after the start of the stream', async () => {
  const failed = (code: string) => ({ type: 'response.failed', response: { id: 'resp_1', status: 'failed', error: { code, message: 'private words' } } });
  for (const answer of [
    events(failed('subscription_sharing_usage_limit_exceeded')), events(...say(0, '{"city":"U').slice(0, 2), failed('subscription_sharing_usage_unavailable')),
    events({ type: 'error', code: 'rate_limit_exceeded', message: 'private words' }), () => new Response('{}', { status: 429 }),
  ]) assert.equal(safeAiError(await failure(askWith(answer))), 'Your ChatGPT plan’s limit is reached for now. Try again later.');
  assert.match(safeAiError(await failure(askWith(events(failed('server_error'))))), /did not return a complete answer/);
  assert.match(safeAiError(await failure(askWith(() => new Response('{}', { status: 401 })))), /Reconnect/);
});
