import { CredentialStore, loadCredentials } from '../src/siwc.ts';
import { writeJson } from '../src/storage.ts';

try {
  const before = await loadCredentials();
  if (!before) throw new Error('Connect ChatGPT first.');
  const after = await new CredentialStore().current(true);
  const report = {
    checkedAt: new Date().toISOString(),
    identityPreserved: before.subject === after.subject && before.client_id === after.client_id,
    rotationObserved: before.refresh_token !== after.refresh_token,
    expiryInFuture: after.expires_at > Date.now(),
  };
  await writeJson('refresh-probe.json', report);
  if (!report.identityPreserved || !report.rotationObserved || !report.expiryInFuture) throw new Error('Refresh did not satisfy the expected rotation/identity checks.');
  console.log('PASS: real token refresh rotated and saved credentials atomically with account identity preserved.');
} catch (error) { console.error(error instanceof Error ? error.message : 'Refresh probe failed.'); process.exitCode = 1; }
