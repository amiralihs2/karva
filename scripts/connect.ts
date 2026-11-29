import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { authorizationUrl, callbackCode, completeAuthorization, hostId, loadCredentials, newAttempt } from '../src/siwc.ts';

const previous = await loadCredentials();
const id = await hostId();
const launchPath = `/start/${randomBytes(24).toString('base64url')}`;
let attempt: ReturnType<typeof newAttempt>;
let consumed = false;
let started = false;
const server = createServer(async (request, response) => {
  response.setHeader('cache-control', 'no-store');
  response.setHeader('referrer-policy', 'no-referrer');
  response.setHeader('content-type', 'text/plain; charset=utf-8');
  const address = server.address();
  if (!address || typeof address === 'string') return response.writeHead(503).end();
  const authority = `127.0.0.1:${address.port}`;
  if (request.headers.host !== authority || request.method !== 'GET') return response.writeHead(403).end('Forbidden.');
  const url = new URL(request.url ?? '/', `http://${authority}`);
  if (url.pathname === launchPath && !started) {
    started = true;
    response.writeHead(302, { location: authorizationUrl(attempt).href }).end();
    return;
  }
  if (url.pathname !== '/auth/callback' || consumed) return response.writeHead(404).end('Not found.');
  try { callbackCode(url, attempt); }
  catch { response.writeHead(400).end('Sign-in could not be verified. Return to the app and start again.'); return; }
  consumed = true;
  try {
    await completeAuthorization(url, attempt);
    response.end('ChatGPT connected to Karva. You can close this tab.');
    console.log('ChatGPT connection verified and saved locally. Run npm run probe:ai next.');
  } catch {
    response.writeHead(400).end('Connection failed verification or the required plan permission was not granted. No credentials were replaced.');
    console.error('Connection failed. Restart npm run connect; verify that your account grants ChatGPT plan use.');
    process.exitCode = 1;
  } finally { clearTimeout(timeout); server.close(); }
});
await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
const address = server.address();
if (!address || typeof address === 'string') throw new Error('Could not start the local callback.');
attempt = newAttempt(`http://127.0.0.1:${address.port}/auth/callback`, id, previous);
const localUrl = `http://127.0.0.1:${address.port}${launchPath}`;
const timeout = setTimeout(() => { console.error('Sign-in timed out. Run npm run connect to retry.'); process.exitCode = 1; server.close(); server.closeAllConnections(); }, 5 * 60_000);
console.log('Complete sign-in in your browser. No password or token should be pasted into this chat.');
console.log(`If the browser does not open, visit this local link: ${localUrl}`);
const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'rundll32' : 'xdg-open';
const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', localUrl] : [localUrl];
spawn(command, args, { stdio: 'ignore' }).on('error', () => console.log('Open the local link above manually.'));
