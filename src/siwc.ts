import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';
import { dataDir, readJson, withCredentialLock, writeJson } from './storage.ts';

export const issuer = 'https://auth.openai.com';
export const resource = 'https://api.openai.com/v1';
export const tokenEndpoint = `${issuer}/api/accounts/oauth/token`;
export const requiredScope = 'chatgpt.tokens.use.direct';
const scope = `openid profile email offline_access resource.invoke ${requiredScope}`;
const jwks = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));

export const credentialsSchema = z.object({
  issuer: z.literal(issuer), subject: z.string().min(1), email: z.string().optional(),
  client_id: z.string().min(1).refine(value => value !== 'dynamic_agent_client'),
  ext_agent_host_id: z.string().min(1), id_token: z.string().min(1),
  access_token: z.string().min(1), refresh_token: z.string().min(1),
  token_type: z.string().refine(value => value.toLowerCase() === 'bearer'),
  scopes: z.array(z.string()).refine(value => value.includes(requiredScope)),
  expires_at: z.number(), model: z.string().optional(),
});
export type Credentials = z.infer<typeof credentialsSchema>;
export type AuthorizationAttempt = {
  state: string; nonce: string; verifier: string; redirectUri: string;
  clientId: string; hostId: string; previous?: Credentials;
};

export async function loadCredentials(dir = dataDir()) {
  const value = await readJson('credentials.json', dir);
  return value === undefined ? undefined : credentialsSchema.parse(value);
}

export async function hostId(dir = dataDir()) {
  return withCredentialLock(async () => {
    const existing = await readJson('host.json', dir);
    if (existing !== undefined) return z.object({ id: z.string().startsWith('urn:uuid:') }).parse(existing).id;
    const id = `urn:uuid:${randomUUID()}`;
    await writeJson('host.json', { id }, dir);
    return id;
  }, dir);
}

export function authorizationUrl(attempt: AuthorizationAttempt) {
  const url = new URL(`${issuer}/api/accounts/authorize`);
  const params: Record<string, string> = {
    client_id: attempt.clientId, ext_agent_host_id: attempt.hostId,
    response_type: 'code', redirect_uri: attempt.redirectUri, scope, resource,
    state: attempt.state, nonce: attempt.nonce, code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(attempt.verifier).digest('base64url'),
  };
  if (attempt.clientId === 'dynamic_agent_client') params.agent_name_hint = 'Karva';
  if (attempt.previous) {
    params.id_token_hint = attempt.previous.id_token;
    if (attempt.previous.email) params.login_hint = attempt.previous.email;
  }
  url.search = new URLSearchParams(params).toString();
  return url;
}

export function newAttempt(redirectUri: string, id: string, previous?: Credentials): AuthorizationAttempt {
  const callback = new URL(redirectUri);
  if (callback.protocol !== 'http:' || callback.hostname !== '127.0.0.1' || callback.pathname !== '/auth/callback') {
    throw new Error('OAuth callback must use http://127.0.0.1:<port>/auth/callback.');
  }
  return {
    state: randomBytes(32).toString('base64url'), nonce: randomBytes(32).toString('base64url'),
    verifier: randomBytes(48).toString('base64url'), redirectUri, hostId: id,
    clientId: previous?.client_id ?? 'dynamic_agent_client', ...(previous ? { previous } : {}),
  };
}

export function callbackCode(url: URL, attempt: AuthorizationAttempt) {
  const returned = Buffer.from(url.searchParams.get('state') ?? '');
  const expected = Buffer.from(attempt.state);
  if (returned.length !== expected.length || !timingSafeEqual(returned, expected)) throw new Error('OAuth state did not match.');
  if (url.searchParams.has('error')) throw new Error('Sign-in was declined or failed. Please start a new attempt.');
  const clientId = url.searchParams.get('client_id') ?? attempt.clientId;
  if (clientId === 'dynamic_agent_client' || !clientId) throw new Error('Registration did not return an issued client ID.');
  if (attempt.clientId !== 'dynamic_agent_client' && attempt.clientId !== clientId) throw new Error('Sign-in returned a different client registration.');
  const code = url.searchParams.get('code');
  if (!code) throw new Error('Sign-in did not return an authorization code.');
  return { code, clientId };
}

const tokenSchema = z.object({
  access_token: z.string().min(1), refresh_token: z.string().min(1),
  id_token: z.string().optional(), token_type: z.string(), expires_in: z.number().positive(),
  scope: z.string().optional(),
});

async function requestTokens(params: Record<string, string>, transport: typeof fetch) {
  const response = await transport(tokenEndpoint, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params), signal: AbortSignal.timeout(30_000), redirect: 'error',
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`ChatGPT token request failed (HTTP ${response.status}). Reconnect if access was revoked; no other billing will be used.`);
  }
  return tokenSchema.parse(await response.json());
}

export async function completeAuthorization(url: URL, attempt: AuthorizationAttempt, dir = dataDir()) {
  const { code, clientId } = callbackCode(url, attempt);
  const tokens = await requestTokens({
    grant_type: 'authorization_code', client_id: clientId, code,
    code_verifier: attempt.verifier, redirect_uri: attempt.redirectUri, resource,
  }, fetch);
  if (!tokens.id_token) throw new Error('Sign-in did not return an ID token.');
  const { payload } = await jwtVerify(tokens.id_token, jwks, { issuer, audience: clientId, requiredClaims: ['sub', 'exp', 'nonce'] });
  if (payload.nonce !== attempt.nonce) throw new Error('ID token nonce did not match.');
  if (attempt.previous && attempt.previous.subject !== payload.sub) throw new Error('Returning sign-in used a different account.');
  const credentials = credentialsSchema.parse({
    issuer, subject: payload.sub, ...(typeof payload.email === 'string' ? { email: payload.email } : {}),
    client_id: clientId, ext_agent_host_id: attempt.hostId,
    id_token: tokens.id_token, access_token: tokens.access_token, refresh_token: tokens.refresh_token,
    token_type: tokens.token_type, scopes: tokens.scope?.split(/\s+/).filter(Boolean) ?? [],
    expires_at: Date.now() + tokens.expires_in * 1000,
    ...(attempt.previous?.model ? { model: attempt.previous.model } : {}),
  });
  await withCredentialLock(async () => {
    const current = await loadCredentials(dir);
    if (current && (current.client_id !== credentials.client_id || current.subject !== credentials.subject)) {
      throw new Error('Another account registration already exists in this installation. Use a separate data directory; it was not overwritten.');
    }
    await writeJson('credentials.json', credentials, dir);
  }, dir);
  return credentials;
}

export class CredentialStore {
  private pending: Promise<Credentials> | undefined;
  constructor(private dir = dataDir(), private transport: typeof fetch = fetch) {}
  /** Resolves when no token refresh is running: stopping halfway would lose the new token. It ends by itself after 30 seconds. */
  async settled() { await this.pending?.catch(() => {}); }
  async current(forceRefresh = false): Promise<Credentials> {
    const credentials = await loadCredentials(this.dir);
    if (!credentials) throw new Error('ChatGPT is not connected. Run npm run connect.');
    if (!forceRefresh && credentials.expires_at > Date.now() + 60_000) return credentials;
    if (!this.pending) {
      this.pending = withCredentialLock(async () => {
        const latest = await loadCredentials(this.dir);
        if (!latest) throw new Error('ChatGPT connection was removed.');
        if (!forceRefresh && latest.expires_at > Date.now() + 60_000) return latest;
        const tokens = await requestTokens({
          grant_type: 'refresh_token', client_id: latest.client_id,
          refresh_token: latest.refresh_token, resource,
        }, this.transport);
        const updated = credentialsSchema.parse({
          ...latest, access_token: tokens.access_token, refresh_token: tokens.refresh_token,
          token_type: tokens.token_type, scopes: tokens.scope?.split(/\s+/).filter(Boolean) ?? latest.scopes,
          expires_at: Date.now() + tokens.expires_in * 1000,
        });
        await writeJson('credentials.json', updated, this.dir);
        return updated;
      }, this.dir).finally(() => { this.pending = undefined; });
    }
    return this.pending;
  }
}
