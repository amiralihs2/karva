import { CredentialStore } from '../src/siwc.ts';
import { listModels } from '../src/transport.ts';
import { writeJson } from '../src/storage.ts';

// Protocol metadata only: never print tokens, prompts, or response contents.
const store = new CredentialStore();
const credentials = await store.current();
const models = await listModels(store);
const model = process.env.JOB_AGENT_MODEL ?? models[0]?.slug;
if (!model || !models.some(item => item.slug === model)) throw new Error('No selected account model is available.');
const response = await fetch('https://api.openai.com/v1/responses', {
  method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000),
  headers: { authorization: `Bearer ${credentials.access_token}`, 'content-type': 'application/json', accept: 'text/event-stream' },
  body: JSON.stringify({ model, input: [{ role: 'user', content: 'Say exactly: connection verified.' }], store: false, stream: true }),
});
const text = await response.text();
const eventTypes: string[] = [];
let jsonKeys: string[] = [];
let errorCode: string | undefined;
try {
  const body = JSON.parse(text);
  jsonKeys = Object.keys(body);
  if (typeof body.error?.code === 'string' && /^[a-z0-9_]{1,100}$/i.test(body.error.code)) errorCode = body.error.code;
} catch {
  for (const line of text.split('\n')) {
    if (!line.startsWith('data:')) continue;
    try {
      const event = JSON.parse(line.slice(5));
      if (typeof event.type === 'string' && /^response\.[a-z_.]+$/.test(event.type) && !eventTypes.includes(event.type)) eventTypes.push(event.type);
    } catch {}
  }
}
const report = {
  checkedAt: new Date().toISOString(), model, httpStatus: response.status,
  contentType: response.headers.get('content-type'), headerNames: [...response.headers.keys()],
  bodyBytes: Buffer.byteLength(text), eventTypes, jsonKeys, errorCode,
  completedEventObserved: eventTypes.includes('response.completed'),
};
await writeJson('wire-probe.json', report);
console.log(JSON.stringify(report, null, 2));
if (!response.ok || !report.completedEventObserved) process.exitCode = 1;
