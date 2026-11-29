import { test } from 'node:test';
import assert from 'node:assert/strict';
import { probeSources } from '../src/sources.ts';

test('source probes distinguish connectivity, missing configuration and unresolved access', async () => {
  const requests: string[] = [];
  const results = await probeSources(async input => {
    const url = String(input); requests.push(url);
    return url.includes('arbeitnow') ? Response.json({ data: [{ title: 'Fixture role' }] }) : Response.json({ jobs: [] });
  });
  assert.equal(results.find(item => item.source === 'Arbeitnow')?.count, 1);
  assert.equal(results.find(item => item.source === 'Himalayas')?.status, 'http-verified');
  assert.equal(results.filter(item => item.status === 'unresolved-access').length, 3);
  assert.equal(requests.some(url => url.includes('linkedin') || url.includes('arbeitsagentur')), false);
});

test('HTTP/network failures cannot be reported as verified sources', async () => {
  const results = await probeSources(async () => new Response('private details', { status: 429 }));
  assert.equal(results.find(item => item.source === 'Arbeitnow')?.status, 'failed');
  assert.equal(JSON.stringify(results).includes('private details'), false);
});
