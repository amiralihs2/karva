import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve, extname, join } from 'node:path';
import { z } from 'zod';
import { AppError, type UpdateStatus } from './domain.ts';
import { prepareDataDir } from './storage.ts';
import { suppliedCv, suppliedCvPreview, maxCvBytes } from './documents.ts';
import { JobService, loadSourceKeys, usableJoobleKey } from './jobs/service.ts';
import type { Updater } from './update.ts';
import { WorkspaceService } from './workspace.ts';
import { authorizationUrl, callbackCode, completeAuthorization, hostId, loadCredentials, newAttempt, type AuthorizationAttempt } from './siwc.ts';
import { withCredentialLock, writeJson } from './storage.ts';

const noUpdates: UpdateStatus = { state: 'blocked', changes: [], message: 'Karva installs updates when you open it from the Mac app or with “npm start”. If this is the Mac app, rebuild it once with “npm run mac:app”.' };
const secureEqual = (a: string, b: string) => { const left = Buffer.from(a), right = Buffer.from(b); return left.length === right.length && timingSafeEqual(left, right); };
async function jsonBody(request: IncomingMessage, limit = 200_000): Promise<unknown> {
  if (!request.headers['content-type']?.startsWith('application/json')) throw new AppError(415, 'Expected a JSON request.');
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new AppError(413, 'This request is too large.');
    chunks.push(Buffer.from(chunk));
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new AppError(400, 'This request could not be read.'); }
}
const reply = (response: ServerResponse, status: number, body: unknown) => { response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(body)); };
/** Everything under /api/jobs, /api/drafts, /api/companies, /api/leads and /api/prompts. Returns false for other addresses. */
async function jobRoutes(jobs: JobService, request: IncomingMessage, response: ServerResponse, path: string): Promise<boolean> {
  const route = `${request.method} ${path}`;
  const body = () => jsonBody(request);
  if (route === 'GET /jobs') { reply(response, 200, jobs.snapshot()); return true; }
  if (route === 'POST /jobs') { reply(response, 201, jobs.addJob(await body())); return true; }
  if (route === 'POST /jobs/search') { reply(response, 202, await jobs.startSearch('user')); return true; }
  if (route === 'POST /jobs/search/cancel') { jobs.cancelSearch(); reply(response, 202, {}); return true; }
  if (route === 'PATCH /jobs/settings') { reply(response, 200, jobs.updateSettings(await body())); return true; }
  if (route === 'PUT /jobs/keys') { reply(response, 200, await jobs.saveKeys(await body())); return true; }
  if (route === 'POST /companies') { reply(response, 201, await jobs.addCompany(await body())); return true; }
  if (route === 'POST /prompts') { reply(response, 201, jobs.addPrompt(await body())); return true; }
  const item = /^(GET|POST|PATCH|DELETE) \/(jobs|drafts|companies|leads|prompts)\/([a-z0-9-]{1,60})(?:\/(match|draft|approve|default|(?:cv|letter)\.(?:docx|pdf)))?$/.exec(route);
  if (!item) return false;
  const [, method, area, id, action = ''] = item;
  // Only the built-in writing prompts have a readable id.
  if (area !== 'prompts' && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) return false;
  switch (`${method} ${area} ${action}`.trim()) {
    case 'GET jobs': reply(response, 200, await jobs.view(id)); return true;
    case 'PATCH jobs': reply(response, 200, jobs.updateJob(id, await body())); return true;
    case 'POST jobs match': await jobs.requestMatch(id); reply(response, 202, {}); return true;
    case 'POST jobs draft': await jobs.requestDraft(id, await body()); reply(response, 202, {}); return true;
    case 'GET drafts': reply(response, 200, jobs.draft(id)); return true;
    case 'PATCH drafts': reply(response, 200, await jobs.updateDraft(id, await body())); return true;
    case 'POST drafts approve': reply(response, 200, jobs.approveDraft(id, await body())); return true;
    case 'GET drafts cv.docx': case 'GET drafts letter.docx': case 'GET drafts cv.pdf': case 'GET drafts letter.pdf': {
      const [kind, type] = action.split('.') as ['cv' | 'letter', 'docx' | 'pdf'], { file, disposition } = await jobs.download(id, kind, type);
      response.writeHead(200, { 'content-type': type === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'content-length': file.length, 'content-disposition': disposition }).end(file); return true;
    }
    case 'PATCH companies': reply(response, 200, jobs.updateCompany(id, await body())); return true;
    case 'DELETE companies': jobs.removeCompany(id); reply(response, 200, {}); return true;
    case 'POST leads': reply(response, 200, jobs.updateLead(id, await body())); return true;
    case 'PATCH prompts': reply(response, 200, jobs.updatePrompt(id, await body())); return true;
    case 'POST prompts default': reply(response, 200, jobs.defaultPrompt(id)); return true;
    case 'DELETE prompts': jobs.removePrompt(id); reply(response, 200, {}); return true;
  }
  return false;
}
function authResult(response: ServerResponse, success: boolean) {
  // Commit a local page before navigation: a cross-site redirect chain can omit a Strict cookie.
  // This also leaves a readable recovery action when a popup cannot return automatically.
  response.writeHead(success ? 200 : 400, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Karva · ${success ? 'Connected' : 'Connection incomplete'}</title><style>body{font:16px/1.6 system-ui,sans-serif;max-width:520px;margin:12vh auto;padding:24px;color:#17212a}h1{font-size:26px}a{display:inline-block;margin-top:16px;padding:10px 18px;background:#1c2832;color:white;border-radius:6px;text-decoration:none}</style><h1>${success ? 'ChatGPT connected' : 'Connection incomplete'}</h1><p>${success ? 'Your ChatGPT connection is saved in your local workspace.' : 'Sign-in could not be verified or plan usage was not enabled. Your previous connection was kept. Return to Settings to try again.'}</p><a href="/#/settings">Return to Karva</a></html>`);
}

export async function createWorkspaceApp(options: { dir: string; port?: number; dev?: boolean; service?: WorkspaceService; jobs?: (service: WorkspaceService) => JobService; updater?: (service: WorkspaceService) => Updater }) {
  const dir = await prepareDataDir(options.dir);
  const service = options.service ?? new WorkspaceService(dir);
  const adzuna = { appId: process.env.JOB_AGENT_ADZUNA_APP_ID ?? '', appKey: process.env.JOB_AGENT_ADZUNA_APP_KEY ?? '' };
  const jobs = options.jobs?.(service) ?? new JobService(service, { ...(adzuna.appId && adzuna.appKey ? { adzuna } : {}), jooble: usableJoobleKey(process.env.JOB_AGENT_JOOBLE_KEY), keys: await loadSourceKeys(dir) });
  const updater = options.updater?.(service);
  jobs.updating = () => !!updater?.installing;
  const launchSecret = randomBytes(32).toString('base64url');
  const sessionSecret = randomBytes(32).toString('base64url');
  let origin = '';
  let auth: { attempt: AuthorizationAttempt; startPath: string; expires: number; started: boolean; consumed: boolean } | undefined;
  let authorizationCompleting = false;
  let vite: Awaited<ReturnType<typeof import('vite')['createServer']>> | undefined;
  const server = createServer(async (request, response) => {
    response.setHeader('cache-control', 'no-store');
    response.setHeader('referrer-policy', 'no-referrer');
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('x-frame-options', 'DENY');
    // Only the development server needs inline scripts and a reload socket.
    response.setHeader('content-security-policy', `default-src 'self'; script-src 'self'${options.dev ? " 'unsafe-inline'" : ''}; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; connect-src 'self'${options.dev ? ' ws://127.0.0.1:*' : ''}; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`);
    const authority = new URL(origin).host;
    if (request.headers.host !== authority) { reply(response, 403, { error: 'This workspace only accepts its local address.' }); return; }
    const url = new URL(request.url ?? '/', origin);
    try {
      if (request.method === 'GET' && secureEqual(url.pathname, `/launch/${launchSecret}`)) {
        response.writeHead(303, { location: '/', 'set-cookie': `job_workspace=${sessionSecret}; HttpOnly; SameSite=Strict; Path=/` }).end(); return;
      }
      // OAuth returns from another origin. Only a live, state-bound attempt can enter this route.
      if (request.method === 'GET' && url.pathname === '/auth/callback') {
        if (!auth || auth.consumed || auth.expires < Date.now()) throw new AppError(400, 'This sign-in attempt expired. Return to Settings and try again.');
        try { callbackCode(url, auth.attempt); }
        catch { if (secureEqual(url.searchParams.get('state') ?? '', auth.attempt.state)) auth.consumed = true; authResult(response, false); return; }
        auth.consumed = true;
        authorizationCompleting = true;
        try { await completeAuthorization(url, auth.attempt, dir); service.signIns++; service.models.expire(); }
        catch { authResult(response, false); return; }
        finally { authorizationCompleting = false; }
        response.setHeader('set-cookie', `job_workspace=${sessionSecret}; HttpOnly; SameSite=Strict; Path=/`);
        authResult(response, true); return;
      }
      const cookie = request.headers.cookie?.split(';').map(value => value.trim()).find(value => value.startsWith('job_workspace='))?.slice('job_workspace='.length) ?? '';
      const authenticated = secureEqual(cookie, sessionSecret);
      if (url.pathname.startsWith('/auth/start/')) {
        if (!authenticated || request.method !== 'GET' || !auth || auth.expires < Date.now() || auth.started || url.pathname !== auth.startPath) throw new AppError(403, 'Start sign-in from this workspace.');
        auth.started = true; response.writeHead(302, { location: authorizationUrl(auth.attempt).href }).end(); return;
      }
      if (!authenticated) {
        if (url.pathname.startsWith('/api/')) { reply(response, 401, { error: 'Open this workspace using the link from the local launcher.' }); return; }
        response.writeHead(401, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><html lang="en"><meta charset="utf-8"><title>Karva · Open workspace</title><body><h1>Open your local workspace</h1><p>Use the link printed by the Karva launcher to open this private workspace.</p></body></html>'); return;
      }
      if (!['GET', 'HEAD'].includes(request.method ?? '') && request.headers.origin !== origin) throw new AppError(403, 'This action must come from the local workspace.');
      if (url.pathname === '/api/update' && request.method === 'GET') { reply(response, 200, updater?.snapshot() ?? noUpdates); return; }
      if (url.pathname === '/api/update/check' && request.method === 'POST') { reply(response, 200, !updater ? noUpdates : updater.installing ? updater.snapshot() : await updater.check()); return; }
      if (updater && url.pathname === '/api/update/install' && request.method === 'POST') {
        const { commit } = z.object({ commit: z.string().regex(/^[0-9a-f]{40,64}$/) }).parse(await jsonBody(request));
        const wait = () => { if (service.analysing || authorizationCompleting) throw new AppError(409, 'Wait until Karva has finished what it’s doing, then update.'); };
        wait(); await jobs.makeRoom(); wait();
        updater.install(commit); reply(response, 202, updater.snapshot()); return;
      }
      if (updater?.installing && request.method !== 'GET') throw new AppError(409, 'Karva is updating. Try again when it has restarted.');
      if (url.pathname === '/api/workspace' && request.method === 'GET') { reply(response, 200, await service.snapshot()); return; }
      const cvPreview = /^\/api\/cv\/([a-f0-9-]{36})\/preview$/.exec(url.pathname);
      if (cvPreview && request.method === 'GET') {
        const document = service.database.document();
        const preview = document && document.id === cvPreview[1] ? await suppliedCvPreview(document, dir) : undefined;
        if (!preview) throw new AppError(404, 'A paginated preview is unavailable for this CV.');
        response.setHeader('x-frame-options', 'SAMEORIGIN');
        response.setHeader('content-security-policy', "default-src 'none'; frame-ancestors 'self'");
        response.writeHead(200, { 'content-type': 'application/pdf', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' }).end(preview.pdf);
        return;
      }
      if (url.pathname === '/api/cv/supplied' && request.method === 'POST') {
        const buffer = await suppliedCv(dir); if (!buffer) throw new AppError(404, 'No previously supplied CV is available. Choose a file instead.');
        reply(response, 201, await service.importCv(buffer, 'Your supplied CV.docx')); return;
      }
      if (url.pathname === '/api/cv' && request.method === 'POST') {
        const body = z.object({ filename: z.string().min(1).max(200), base64: z.string().min(1).max(Math.ceil(maxCvBytes * 4 / 3) + 4) }).parse(await jsonBody(request, 7_100_000));
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body.base64)) throw new AppError(400, 'This file upload could not be read.');
        reply(response, 201, await service.importCv(Buffer.from(body.base64, 'base64'), body.filename)); return;
      }
      if (url.pathname === '/api/analysis' && request.method === 'POST') { reply(response, 202, await service.startAnalysis()); return; }
      if (url.pathname === '/api/analysis/cancel' && request.method === 'POST') { service.cancelAnalysis(); reply(response, 202, { cancelled: true }); return; }
      if (url.pathname === '/api/profile' && request.method === 'PATCH') { reply(response, 200, service.updateDraft(await jsonBody(request))); return; }
      if (url.pathname === '/api/profile/answer' && request.method === 'POST') { reply(response, 200, service.answerQuestion(await jsonBody(request))); return; }
      if (url.pathname === '/api/profile/accept' && request.method === 'POST') {
        const body = z.object({ id: z.string().uuid(), revision: z.number().int().nonnegative() }).parse(await jsonBody(request));
        reply(response, 200, service.database.acceptDraft(body.id, body.revision)); return;
      }
      if (url.pathname === '/api/auth/disconnect' && request.method === 'POST') {
        if (authorizationCompleting) throw new AppError(409, 'Wait for sign-in to finish before disconnecting.');
        auth = undefined;
        await service.disconnect();
        reply(response, 200, { connected: false }); return;
      }
      if (url.pathname === '/api/auth/start' && request.method === 'POST') {
        if (authorizationCompleting) throw new AppError(409, 'Sign-in is finishing. Wait a moment.');
        // A new attempt replaces an abandoned one; callbacks for the old attempt no longer match its state.
        const previous = await loadCredentials(dir);
        auth = { attempt: newAttempt(`${origin}/auth/callback`, await hostId(dir), previous), startPath: `/auth/start/${randomBytes(24).toString('base64url')}`, expires: Date.now() + 300_000, started: false, consumed: false };
        reply(response, 200, { url: auth.startPath }); return;
      }
      if (url.pathname === '/api/ai-models' && request.method === 'GET') { reply(response, 200, await service.models.view()); return; }
      if (url.pathname === '/api/ai-models' && request.method === 'PUT') { reply(response, 200, await service.models.save(await jsonBody(request))); return; }
      if (url.pathname === '/api/model' && request.method === 'POST') {
        const body = z.object({ model: z.string().min(1).max(120) }).parse(await jsonBody(request));
        await service.models.requireAvailable([body.model]);
        await withCredentialLock(async () => {
          const credentials = await loadCredentials(dir); if (!credentials) throw new AppError(400, 'Connect ChatGPT first.');
          await writeJson('credentials.json', { ...credentials, model: body.model }, dir);
        }, dir);
        reply(response, 200, { model: body.model }); return;
      }
      if (url.pathname.startsWith('/api/') && await jobRoutes(jobs, request, response, url.pathname.slice('/api'.length))) return;
      if (url.pathname.startsWith('/api/')) throw new AppError(404, 'This action is not available.');
      if (!['GET', 'HEAD'].includes(request.method ?? '')) throw new AppError(405, 'This method is not supported.');
      if (vite) { vite.middlewares(request, response, () => reply(response, 404, { error: 'Page not found.' })); return; }
      const root = resolve('dist');
      const path = resolve(root, `.${decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)}`);
      if (!path.startsWith(root + '/')) throw new AppError(404, 'Page not found.');
      const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png' };
      // While an update builds, the current interface is kept in dist.previous.
      try { const content = await readFile(path).catch(error => updater?.installing ? readFile(resolve('dist.previous', path.slice(root.length + 1))) : Promise.reject(error)); response.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(content); }
      catch { throw new AppError(404, 'Page not found.'); }
    } catch (error) {
      if (response.headersSent) { response.end(); return; }
      if (error instanceof AppError) reply(response, error.status, { error: error.message });
      else if (error instanceof z.ZodError) reply(response, 400, { error: 'Some fields are invalid. Check your changes and try again.' });
      else reply(response, 500, { error: 'The action could not finish. Your saved data was kept. Please retry.' });
    }
  });
  if (options.dev) {
    const { createServer: createViteServer } = await import('vite');
    vite = await createViteServer({ configFile: resolve('vite.config.ts'), server: { middlewareMode: true, ws: { server }, allowedHosts: ['127.0.0.1'] } });
  }
  try {
    await new Promise<void>((resolveListen, reject) => { server.once('error', reject); server.listen(options.port ?? 0, '127.0.0.1', resolveListen); });
  } catch (error) { await vite?.close(); await jobs.close(); await service.close(); throw error; }
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not open local workspace.');
  origin = `http://127.0.0.1:${address.port}`;
  return { server, service, jobs, updater, origin, launchUrl: `${origin}/launch/${launchSecret}`,
    close: async () => { await updater?.stop(); await jobs.close(); await service.close(); await vite?.close(); server.closeAllConnections(); await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done())); },
  };
}
