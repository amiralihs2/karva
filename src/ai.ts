import { Output, streamText } from 'ai';
import { createOpenAI } from '@ai-sdk/openai';
import type { z } from 'zod';
import type { CredentialStore } from './siwc.ts';
import { siwcModel } from './transport.ts';

export type AskOptions<T extends z.ZodType> = {
  schema: T; system: string; prompt: string; signal: AbortSignal; maxCharacters?: number; webSearch?: boolean;
};
/** Structured answer plus the addresses the web search really returned. */
export type Answer<T> = { value: T; sources: string[] };
export type Ask = <T extends z.ZodType>(options: AskOptions<T>) => Promise<Answer<z.infer<T>>>;

/** One structured request on the user's own ChatGPT plan: no retries, no paid fallback, no partial results. */
export function createAsk(model: string, store: CredentialStore): Ask {
  return async ({ schema, system, prompt, signal, maxCharacters = 45_000, webSearch }) => {
    const limit = new AbortController();
    let failure: unknown, characters = 0;
    const sources = new Set<string>(), messages = new Map<string, { text: string; phase?: unknown }>();
    const message = (id: string) => messages.get(id) ?? messages.set(id, { text: '' }).get(id)!;
    const result = streamText({
      model: siwcModel(model, store), maxRetries: 0, abortSignal: AbortSignal.any([signal, limit.signal]),
      system, prompt, output: Output.object({ schema }), providerOptions: { openai: { store: false } },
      // This provider instance only describes the tool; the request itself uses the model above.
      ...(webSearch ? { tools: { web_search: createOpenAI({ apiKey: 'unused-tool-schema-marker' }).tools.webSearch({ searchContextSize: 'medium', userLocation: { type: 'approximate', country: 'DE' } }) } } : {}),
      onError: ({ error }) => { failure = error; },
    });
    for await (const part of result.fullStream) {
      if (part.type === 'text-start' || part.type === 'text-end') message(part.id).phase ??= part.providerMetadata?.openai?.phase;
      if (part.type === 'text-delta') {
        if ((characters += part.text.length) > maxCharacters) { limit.abort(); throw new Error('The answer exceeded its size limit.'); }
        message(part.id).text += part.text;
      }
      if (part.type === 'source' && part.sourceType === 'url') sources.add(part.url);
      if (part.type === 'tool-result' && part.toolName === 'web_search') {
        const { action, sources: listed = [] } = part.output as { action?: { type: string; url?: string | null }; sources?: { type: string; url?: string }[] };
        // A page the model opened itself counts as seen, also when no search listed it.
        for (const url of [...listed.map(source => source.url), action?.type === 'openPage' ? action.url : undefined]) if (url) sources.add(url);
      }
    }
    if (failure) throw failure;
    signal.throwIfAborted();
    if (await result.finishReason !== 'stop') throw new Error('The answer was not finished.');
    // The model may talk before it answers, or answer twice. The SDK joins all messages, so the last answer is read here.
    const written = [...messages.values()].filter(item => item.text.trim()), answer = written.findLast(item => item.phase === 'final_answer') ?? written.findLast(item => item.phase !== 'commentary');
    let value: unknown;
    try { value = JSON.parse(answer?.text ?? ''); } catch { throw new Error('The answer was not valid JSON.'); }
    return { value: schema.parse(value) as z.infer<typeof schema>, sources: [...sources] };
  };
}

/** The SDK wraps the real reason, so the whole chain is read. */
function reasons(error: unknown) {
  const messages: string[] = [];
  for (let next = error; next instanceof Error && messages.length < 6; next = next.cause) messages.push(next.message);
  return messages.join('\n');
}
/** Provider errors can contain request data, so only the status code may reach the user or the database. */
export function safeAiError(error: unknown) {
  const text = reasons(error), status = /\(\w*(?:rate_limit|usage_limit|usage_unavailable)\w*\)/.test(text) ? '429' : text.match(/HTTP (\d{3})/)?.[1];
  if (status === '429') return 'Your ChatGPT plan’s limit is reached for now. Try again later.';
  if (status === '401' || status === '403') return 'ChatGPT refused the connection. Reconnect it in Settings.';
  return status ? `ChatGPT could not finish this request (HTTP ${status}). Try again later.` : 'ChatGPT did not return a complete answer. Try again.';
}
