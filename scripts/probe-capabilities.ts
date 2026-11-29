import { Output, streamText } from 'ai';
import { createOpenAI } from '@ai-sdk/openai';
import { z } from 'zod';
import { loadCredentials } from '../src/siwc.ts';
import { siwcModel } from '../src/transport.ts';
import { writeJson } from '../src/storage.ts';

const credentials = await loadCredentials();
if (!credentials?.model) throw new Error('Run npm run connect and npm run probe:ai first.');
const model = siwcModel(credentials.model);
const report: { checkedAt: string; structuredOutput: string; nativeWebSearch: string; error?: string } = {
  checkedAt: new Date().toISOString(), structuredOutput: 'not-tested', nativeWebSearch: 'not-tested',
};
try {
  let failure: unknown;
  const result = streamText({
    model, maxRetries: 0, abortSignal: AbortSignal.timeout(60_000),
    prompt: 'Return phase "phase-0" and verified true.',
    output: Output.object({ schema: z.object({ phase: z.literal('phase-0'), verified: z.literal(true) }) }),
    providerOptions: { openai: { store: false } },
    onError: ({ error }) => { failure = error; },
  });
  try { await result.text; } catch (error) { throw failure ?? error; }
  const value = await result.output;
  if (!value.verified) throw new Error('Structured output did not validate.');
  report.structuredOutput = 'verified-live';
  console.log('PASS: real schema-constrained structured output validated.');
} catch (error) {
  report.structuredOutput = 'failed';
  report.error = error instanceof Error ? error.message : 'Structured output failed';
  console.log(`Structured output not verified: ${report.error}`);
}
try {
  let searched = false;
  let failure: unknown;
  // This provider instance supplies a tool schema only; inference uses the SIWC model above.
  const schemas = createOpenAI({ apiKey: 'unused-tool-schema-marker' });
  const result = streamText({
    model, maxRetries: 0, abortSignal: AbortSignal.timeout(90_000),
    prompt: 'Use web search once to find one publicly indexed LinkedIn hiring post mentioning an internship in Germany. Return a source link, and do not claim the vacancy is still open.',
    tools: { web_search: schemas.tools.webSearch({ searchContextSize: 'low' }) },
    toolChoice: { type: 'tool', toolName: 'web_search' },
    providerOptions: { openai: { store: false } },
    onError: ({ error }) => { failure = error; },
  });
  for await (const part of result.fullStream) {
    if (part.type === 'tool-call' && part.toolName === 'web_search') searched = true;
  }
  if (failure) throw failure;
  const text = await result.text;
  if (!searched || !text.trim()) throw new Error('No completed web-search tool call with a text result was observed.');
  report.nativeWebSearch = 'verified-live-partial-public-index-only';
  console.log('PASS: native web search executed using the connected ChatGPT plan. Public indexing does not prove complete LinkedIn coverage or direct-site access.');
} catch (error) {
  report.nativeWebSearch = 'failed';
  report.error = error instanceof Error ? error.message : 'Native web search failed';
  console.log(`Native web search not verified: ${report.error}`);
}
await writeJson('capability-probe.json', report);
if (report.structuredOutput === 'failed' || report.nativeWebSearch === 'failed') process.exitCode = 1;
