import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { authorizationUrl, callbackCode, CredentialStore, hostId, issuer, loadCredentials, newAttempt, requiredScope, type Credentials } from '../src/siwc.ts';
import { writeJson } from '../src/storage.ts';

const saved: Credentials = {
  issuer, subject: 'fixture-subject', client_id: 'oaiapp_fixture', ext_agent_host_id: 'urn:uuid:fixture',
  id_token: 'fixture-id', access_token: 'fixture-access', refresh_token: 'fixture-refresh',
  token_type: 'Bearer', scopes: [requiredScope], expires_at: 0,
};

test('new authorization uses PKCE, required permission and its own app registration', () => {
  const attempt = newAttempt('http://127.0.0.1:45678/auth/callback', 'urn:uuid:fixture');
  const url = authorizationUrl(attempt);
  assert.equal(url.origin, issuer);
  assert.equal(url.searchParams.get('client_id'), 'dynamic_agent_client');
  assert.equal(url.searchParams.get('agent_name_hint'), 'Karva');
  assert.equal(url.searchParams.get('code_challenge'), createHash('sha256').update(attempt.verifier).digest('base64url'));
  assert.ok(url.searchParams.get('scope')?.split(' ').includes(requiredScope));
  assert.equal(url.searchParams.get('client_secret'), null);
});

test('returning authorization reuses its registration and omits the new-app name', () => {
  const url = authorizationUrl(newAttempt('http://127.0.0.1:45678/auth/callback', 'urn:uuid:fixture', saved));
  assert.equal(url.searchParams.get('client_id'), saved.client_id);
  assert.equal(url.searchParams.get('agent_name_hint'), null);
});

test('callbacks reject wrong state, missing issued IDs, and changed registrations', () => {
  const attempt = newAttempt('http://127.0.0.1:45678/auth/callback', 'urn:uuid:fixture');
  const callback = new URL(attempt.redirectUri);
  callback.search = new URLSearchParams({ state: 'wrong', code: 'fixture', client_id: 'oaiapp_fixture' }).toString();
  assert.throws(() => callbackCode(callback, attempt), /state/);
  callback.searchParams.set('state', attempt.state);
  callback.searchParams.delete('client_id');
  assert.throws(() => callbackCode(callback, attempt), /issued/);
  callback.searchParams.set('client_id', 'oaiapp_fixture');
  assert.equal(callbackCode(callback, attempt).clientId, 'oaiapp_fixture');
  const returning = { ...attempt, clientId: 'oaiapp_other' };
  assert.throws(() => callbackCode(callback, returning), /different client/);
});

test('localhost and alternate callback paths cannot replace the required loopback URI', () => {
  assert.throws(() => newAttempt('http://localhost:1455/auth/callback', 'fixture'), /127.0.0.1/);
  assert.throws(() => newAttempt('http://127.0.0.1:1455/callback', 'fixture'), /auth\/callback/);
});

test('host identity is stable across launches and saved owner-only', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'job-agent-host-'));
  try {
    assert.equal(await hostId(dir), await hostId(dir));
    if (process.platform !== 'win32') assert.equal((await stat(join(dir, 'host.json'))).mode & 0o777, 0o600);
  } finally { await rm(dir, { recursive: true }); }
});

test('concurrent requests rotate and persist credentials exactly once', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'job-agent-refresh-'));
  try {
    await writeJson('credentials.json', saved, dir);
    let calls = 0;
    const mock: typeof fetch = async (_url, init) => {
      calls++;
      const body = init?.body as URLSearchParams;
      assert.equal(body.get('client_id'), saved.client_id);
      assert.equal(body.get('grant_type'), 'refresh_token');
      return Response.json({ access_token: 'new-access', refresh_token: 'new-refresh', token_type: 'Bearer', expires_in: 3600, scope: requiredScope });
    };
    const store = new CredentialStore(dir, mock);
    const [first, second] = await Promise.all([store.current(), store.current()]);
    assert.equal(calls, 1);
    assert.equal(first.access_token, second.access_token);
    assert.equal((await loadCredentials(dir))?.refresh_token, 'new-refresh');
  } finally { await rm(dir, { recursive: true }); }
});

test('failed refresh does not destroy the saved registration or leak the response body', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'job-agent-failed-refresh-'));
  try {
    await writeJson('credentials.json', saved, dir);
    const store = new CredentialStore(dir, async () => new Response('secret-provider-detail', { status: 400 }));
    await assert.rejects(store.current(), error => error instanceof Error && /HTTP 400/.test(error.message) && !error.message.includes('secret-provider-detail'));
    assert.equal((await loadCredentials(dir))?.refresh_token, saved.refresh_token);
  } finally { await rm(dir, { recursive: true }); }
});
