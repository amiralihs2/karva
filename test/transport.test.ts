import { test } from 'node:test';
import assert from 'node:assert/strict';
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
