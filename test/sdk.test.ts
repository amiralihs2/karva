import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOpenAI } from '@ai-sdk/openai';
import { createSiwcFetch } from '../src/transport.ts';

test('installed AI SDK preserves namespaced function calls through the SIWC transport', async () => {
  const item = { type: 'function_call', id: 'fc_fixture', call_id: 'call_fixture', name: 'probe_status', arguments: '{}', namespace: 'job_agent', status: 'completed' };
  const events = [
    { type: 'response.created', response: { id: 'resp_fixture', created_at: 1, model: 'fixture-model' } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress' } },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: {} },
  ];
  const provider = createOpenAI({
    apiKey: 'unused-fixture-marker',
    fetch: createSiwcFetch(async () => 'fixture-token', async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.store, false);
      assert.equal(body.stream, true);
      assert.equal(body.tools[0].type, 'namespace');
      const wire = events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('');
      return new Response(wire, { headers: { 'content-type': 'text/event-stream' } });
    }),
  });
  const response = await provider.responses('fixture-model').doStream({
    prompt: [{ role: 'user', content: [{ type: 'text', text: 'Call the fixture tool.' }] }],
    tools: [{ type: 'function', name: 'probe_status', inputSchema: { type: 'object', properties: {} } }],
  });
  const parts = [];
  for await (const part of response.stream) parts.push(part);
  assert.equal(parts.some(part => part.type === 'error'), false);
  const call = parts.find(part => part.type === 'tool-call');
  assert.equal(call?.toolName, 'probe_status');
  assert.equal(call?.input, '{}');
  assert.equal(call?.providerMetadata?.openai?.namespace, 'job_agent');
});
