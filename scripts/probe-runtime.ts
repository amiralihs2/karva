import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as pause } from 'node:timers/promises';
import { readJson, writeJson } from '../src/storage.ts';

const startedAt = Date.now();
const token = randomBytes(32).toString('base64url');
const port = 2030;
const base = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ['node_modules/eve/bin/eve.js', 'start', '--host', '127.0.0.1', '--port', String(port)], {
  env: { ...process.env, EVE_TELEMETRY_DISABLED: '1', JOB_AGENT_LOCAL_TOKEN: token, JOB_AGENT_SCHEDULE_PROBE: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let output = '';
child.stdout.on('data', chunk => { output = (output + String(chunk)).slice(-20_000); });
child.stderr.on('data', chunk => { output = (output + String(chunk)).slice(-20_000); });
const report = { checkedAt: new Date().toISOString(), health: false, rejectsUnauthenticated: false, authenticatedInfo: false, scheduleTick: false, liveModel: 'not tested by this runtime infrastructure probe' };
try {
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) throw new Error('Built eve server exited before becoming healthy.');
    try {
      const response = await fetch(`${base}/eve/v1/health`, { signal: AbortSignal.timeout(500) });
      const body = await response.json() as { ok?: boolean };
      if (response.ok && body.ok) { report.health = true; break; }
    } catch {}
    await pause(250);
  }
  if (!report.health) throw new Error('Built eve server did not become healthy.');
  console.log('PASS: built eve server health.');
  const unauthenticated = await fetch(`${base}/eve/v1/info`, { signal: AbortSignal.timeout(5_000) });
  report.rejectsUnauthenticated = unauthenticated.status === 401;
  await unauthenticated.body?.cancel();
  const authenticated = await fetch(`${base}/eve/v1/info`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5_000) });
  report.authenticatedInfo = authenticated.ok;
  await authenticated.body?.cancel();
  if (!report.rejectsUnauthenticated || !report.authenticatedInfo) throw new Error('Built-runtime route authentication did not pass.');
  console.log('PASS: unauthenticated traffic rejected; per-launch token accepted.');
  console.log('Waiting for one real schedule tick (no AI request or quota use).');
  const deadline = Date.now() + 70_000;
  while (Date.now() < deadline) {
    const tick = await readJson('schedule-probe.json') as { tickAt?: string; aiCalled?: boolean } | undefined;
    if (tick?.tickAt && Date.parse(tick.tickAt) >= startedAt && tick.aiCalled === false) { report.scheduleTick = true; break; }
    await pause(1000);
  }
  if (!report.scheduleTick) throw new Error('No schedule tick was observed in the built runtime.');
  console.log('PASS: real built-runtime schedule tick persisted.');
  console.log('Live SIWC inference/tool use remains a separate gate requiring the user’s app connection.');
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Runtime probe failed.');
  if (output) console.error(output);
  process.exitCode = 1;
} finally {
  await writeJson('runtime-probe.json', report);
  if (child.exitCode === null) {
    child.kill('SIGTERM');
    const exited = once(child, 'exit');
    await Promise.race([exited, pause(5000)]);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
}
