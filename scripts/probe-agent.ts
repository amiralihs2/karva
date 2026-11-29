import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as pause } from 'node:timers/promises';
import { Client, SessionNotActiveError } from 'eve/client';
import { loadCredentials } from '../src/siwc.ts';
import { writeJson } from '../src/storage.ts';

const credentials = await loadCredentials();
if (!credentials?.model) throw new Error('Run npm run connect and npm run probe:ai first.');
let child: ChildProcess | undefined;
let serverLog = '';
const verificationWord = `verification-${randomBytes(8).toString('hex')}`;
const closeOnly = process.argv.includes('--close-only');
const report = { checkedAt: new Date().toISOString(), completedTurn: false, actualToolCall: false, restartContext: false, sessionClosed: false };

async function stopServer() {
  const current = child;
  if (!current || current.exitCode !== null || current.signalCode !== null) return;
  const exited = once(current, 'exit');
  current.kill('SIGTERM');
  const timeout = AbortSignal.timeout(5000);
  await Promise.race([exited, pause(5000, undefined, { signal: timeout }).catch(() => {})]);
  if (current.exitCode === null && current.signalCode === null) current.kill('SIGKILL');
}

async function startServer() {
  const token = randomBytes(32).toString('base64url');
  child = spawn(process.execPath, ['node_modules/eve/bin/eve.js', 'start', '--host', '127.0.0.1', '--port', '2030'], {
    env: { ...process.env, EVE_TELEMETRY_DISABLED: '1', JOB_AGENT_LOCAL_TOKEN: token, JOB_AGENT_SCHEDULE_PROBE: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverLog = '';
  const collect = (chunk: Buffer) => { serverLog = (serverLog + chunk.toString()).slice(-20_000); };
  child.stdout!.on('data', collect); child.stderr!.on('data', collect);
  const client = new Client({ baseUrl: 'http://127.0.0.1:2030', auth: { bearer: token } });
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) throw new Error('Built eve server stopped unexpectedly.');
    try {
      const health = await fetch('http://127.0.0.1:2030/eve/v1/health', { signal: AbortSignal.timeout(500) });
      await health.body?.cancel();
      if (health.ok) return client;
    } catch {}
    await pause(250);
  }
  throw new Error('Built eve server did not become ready.');
}

async function closeSession(session: ReturnType<Client['sessions']['attach']>) {
  let accepted = false;
  for (let i = 0; i < 40; i++) {
    try { await session.end({ reason: 'Integration probe complete' }); accepted = true; break; }
    catch (error) {
      if (!SessionNotActiveError.is(error) || !error.retryable) throw error;
      await pause(250);
    }
  }
  if (!accepted) return false;
  // Observe the canonical terminal fact; the end-delivery reader can finish
  // before delivery.settled even though the session was retired successfully.
  for (let i = 0; i < 20; i++) {
    const snapshot = await session.snapshot({ signal: AbortSignal.timeout(5000) });
    if (snapshot.events.some(event => event.type === 'session.ended')) return true;
    await pause(250);
  }
  return false;
}

try {
  let client = await startServer();
  if (closeOnly) {
    const { session } = await client.sessions.create();
    report.sessionClosed = await closeSession(session);
    if (!report.sessionClosed) throw new Error('Idle session retirement could not be verified.');
    console.log('PASS: session closed with canonical terminal state verified; no model call was made.');
  } else {
  const { session, delivery } = await client.sessions.create({ message: `Run a connection test and call probe_status. Remember this verification word for a later turn: ${verificationWord}.` });
  const calls = new Map<string, string>();
  const timeout = AbortSignal.timeout(120_000);
  for await (const event of delivery.stream({ signal: timeout })) {
    if (event.type === 'call.requested') calls.set(event.data.callId, event.data.capability.name);
    if (event.type === 'call.settled' && event.data.outcome === 'completed' && calls.get(event.data.callId)?.endsWith('probe_status')) report.actualToolCall = true;
  }
  const result = await delivery.result({ signal: timeout });
  if (result.status !== 'completed') throw new Error(`Built eve turn ${result.status}${result.error ? `: ${result.error.message}` : ''}`);
  report.completedTurn = true;
  if (!report.actualToolCall) throw new Error('Turn completed without an observed successful probe_status tool call.');
  console.log('PASS: real SIWC model call and actual tool execution inside built eve.');
  await stopServer();
  client = await startServer();
  const attached = client.sessions.attach(session.id);
  const followup = await attached.send('Reply with only the verification word I gave you in the previous turn. Do not call any tools.');
  const resumed = await followup.result({ signal: AbortSignal.timeout(120_000) });
  report.restartContext = resumed.status === 'completed' && resumed.reply?.trim() === verificationWord;
  if (!report.restartContext) throw new Error('Context did not survive the built runtime restart.');
  console.log('PASS: context survived a real server restart with store:false.');
  report.sessionClosed = await closeSession(attached);
  if (!report.sessionClosed) throw new Error('Completed session retirement could not be verified.');
  console.log('PASS: completed session closed cleanly.');
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Live agent probe failed.');
  // Runtime diagnostics stay local; no token or request payload is printed.
  await writeJson('agent-probe-log.json', { serverLog });
  console.error('Runtime diagnostics saved privately in .data/agent-probe-log.json.');
  process.exitCode = 1;
} finally {
  await stopServer();
  await writeJson(closeOnly ? 'agent-cleanup-probe.json' : 'agent-probe.json', report);
}
