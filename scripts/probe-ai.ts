import { streamText } from 'ai';
import { CredentialStore, loadCredentials } from '../src/siwc.ts';
import { listModels, siwcModel } from '../src/transport.ts';
import { withCredentialLock, writeJson } from '../src/storage.ts';

try {
  const store = new CredentialStore();
  const credentials = await store.current();
  const models = await listModels(store);
  const selected = process.env.JOB_AGENT_MODEL ?? credentials.model ?? models[0]?.slug;
  if (!selected || !models.some(model => model.slug === selected)) throw new Error('Select a model from the connected account catalog with JOB_AGENT_MODEL.');
  console.log(`Testing the connected ChatGPT plan with ${selected}.`);
  let streamError: unknown;
  const result = streamText({
    model: siwcModel(selected, store),
    prompt: 'Reply with exactly: Karva connection verified.',
    maxRetries: 0, abortSignal: AbortSignal.timeout(60_000),
    providerOptions: { openai: { store: false } },
    onError: ({ error }) => { streamError = error; },
  });
  let text: string;
  try { text = await result.text; } catch (error) { throw streamError ?? error; }
  const finishReason = await result.finishReason;
  if (finishReason === 'error' || !text.trim()) throw new Error('The model did not produce a completed text response.');
  await withCredentialLock(async () => {
    const latest = await loadCredentials();
    if (!latest) throw new Error('Connection was removed during the probe.');
    await writeJson('credentials.json', { ...latest, model: selected });
  });
  console.log('PASS: real streaming inference completed. Model selection saved.');
  console.log('Next gate: run the same model through the built eve runtime.');
} catch (error) { console.error(error instanceof Error ? error.message : 'AI connection test failed.'); process.exitCode = 1; }
