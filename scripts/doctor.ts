import { execFileSync } from 'node:child_process';
import { access } from 'node:fs/promises';
import { loadCredentials } from '../src/siwc.ts';

console.log(`Node: ${process.version} (${Number(process.versions.node.split('.')[0]) >= 24 ? 'supported' : 'Node 24+ required'})`);
try {
  const executable = process.env.JOB_AGENT_SOFFICE_PATH ?? 'soffice';
  const output = execFileSync(executable, ['--version'], { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'pipe'] });
  console.log(`PDF converter: ${output.trim()}`);
} catch { console.log('PDF converter: not verified. Set JOB_AGENT_SOFFICE_PATH to a working LibreOffice executable.'); }
console.log(`ChatGPT: ${await loadCredentials() ? 'saved connection present; not live-tested by doctor' : 'not connected; run npm run connect'}`);
for (const name of ['cv', 'cover-letter']) {
  const variable = name === 'cv' ? 'JOB_AGENT_CV_DOCX' : 'JOB_AGENT_COVER_LETTER_DOCX';
  const path = process.env[variable];
  let present = false;
  if (path) { try { await access(path); present = true; } catch {} }
  console.log(`${name} DOCX: ${present ? 'file available; fidelity not tested yet' : `not provided (set ${variable} after supplying the file)`}`);
}
console.log('Phase 0 is not complete until live AI, built eve execution, scheduling and actual document fidelity pass.');
