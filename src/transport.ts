import { createOpenAI } from '@ai-sdk/openai';
import { CredentialStore } from './siwc.ts';

const unsupported = [
  'background', 'conversation', 'max_output_tokens', 'max_tool_calls', 'metadata',
  'moderation', 'multi_agent', 'prompt', 'prompt_cache_retention', 'safety_identifier',
  'temperature', 'top_logprobs', 'top_p', 'truncation', 'user',
];

export function prepareSiwcRequest(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Responses request.');
  const body = structuredClone(value) as Record<string, unknown>;
  if (body.stream !== true) throw new Error('SIWC requires streaming. A non-streaming SDK call cannot be silently converted.');
  if (body.previous_response_id != null || body.conversation != null) throw new Error('SIWC HTTP requests must include full context; server-side conversation references are unsupported.');
  if (!Array.isArray(body.input)) throw new Error('SIWC requires an input array containing the necessary context.');
  for (const field of unsupported) delete body[field];
  body.store = false;
  body.input = body.input.map(item => {
    if (item && typeof item === 'object' && item.role === 'system') return { ...item, role: 'developer' };
    return item;
  });
  if (Array.isArray(body.tools)) {
    const functions = body.tools.filter(tool => tool.type === 'function' || tool.type === 'custom');
    const others = body.tools.filter(tool => tool.type !== 'function' && tool.type !== 'custom');
    const allowed = new Set(['namespace', 'web_search', 'web_search_preview']);
    if (others.some(tool => !allowed.has(tool.type))) throw new Error('This tool is unsupported on the SIWC route.');
    body.tools = [...others, ...(functions.length ? [{ type: 'namespace', name: 'job_agent', description: 'Tools belonging to the job application assistant.', tools: functions }] : [])];
  }
  return body;
}

export function requireCompletedStream(body: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  let pending = '';
  let completed = false;
  const inspect = (line: string) => {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    const event = JSON.parse(data) as { type?: string; code?: string; error?: { code?: string }; response?: { error?: { code?: string } } };
    if (event.type === 'response.completed') completed = true;
    if (event.type === 'response.failed' || event.type === 'response.incomplete' || event.type === 'error') {
      // Plan limits arrive here as well; the code in brackets is how the callers recognise them.
      const code = event.response?.error?.code ?? event.error?.code ?? event.code;
      const safeCode = code && /^[a-z0-9_]{1,100}$/i.test(code) ? ` (${code})` : '';
      throw new Error(`ChatGPT did not complete the response${safeCode}. No other billing was used.`);
    }
  };
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      pending += decoder.decode(chunk, { stream: true });
      let newline;
      while ((newline = pending.indexOf('\n')) !== -1) {
        inspect(pending.slice(0, newline).replace(/\r$/, ''));
        pending = pending.slice(newline + 1);
      }
      if (pending.length > 8_000_000) throw new Error('Responses event exceeded the diagnostic size limit.');
      controller.enqueue(chunk);
    },
    flush() {
      pending += decoder.decode();
      if (pending.trim()) inspect(pending);
      if (!completed) throw new Error('ChatGPT stream ended without response.completed; partial output was not accepted.');
    },
  }));
}

export function createSiwcFetch(
  getToken: () => Promise<string>, upstream: typeof fetch = fetch,
  observe?: (metadata: { streaming: boolean; inputItems: number; toolGroups: number }) => void,
): typeof fetch {
  return async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.href !== 'https://api.openai.com/v1/responses' || init?.method !== 'POST') throw new Error('SIWC transport only permits the official Responses endpoint.');
    if (typeof init.body !== 'string') throw new Error('SIWC transport expects a JSON request body.');
    const body = prepareSiwcRequest(JSON.parse(init.body));
    const headers = new Headers(init.headers);
    headers.set('authorization', `Bearer ${await getToken()}`);
    headers.set('accept', 'text/event-stream');
    headers.delete('openai-organization');
    headers.delete('openai-project');
    observe?.({ streaming: true, inputItems: (body.input as unknown[]).length, toolGroups: Array.isArray(body.tools) ? body.tools.length : 0 });
    const response = await upstream(url, { ...init, headers, body: JSON.stringify(body), redirect: 'error' });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`ChatGPT inference failed (HTTP ${response.status}). Check connection and plan usage. No other billing was used.`);
    }
    const contentType = response.headers.get('content-type');
    if (!response.body || (contentType && !contentType.includes('text/event-stream'))) {
      const type = response.headers.get('content-type')?.replace(/[^a-z0-9;=+./ -]/gi, '').slice(0, 100) ?? 'missing content-type';
      await response.body?.cancel();
      throw new Error(`ChatGPT returned an unexpected response format (${type}); it was not accepted as a completed stream.`);
    }
    const responseHeaders = new Headers(response.headers);
    // Observed on the supported SIWC route: valid SSE sometimes omits this header.
    // Wire parsing must still reach response.completed; JSON/empty bodies fail closed.
    if (!contentType) responseHeaders.set('content-type', 'text/event-stream');
    return new Response(requireCompletedStream(response.body), { status: response.status, headers: responseHeaders });
  };
}

export function siwcModel(modelId: string, store = new CredentialStore()) {
  return createOpenAI({
    baseURL: 'https://api.openai.com/v1',
    apiKey: 'local-credential-store-managed',
    fetch: createSiwcFetch(async () => (await store.current()).access_token),
  }).responses(modelId);
}

export async function listModels(store = new CredentialStore()) {
  const credentials = await store.current();
  const response = await fetch('https://api.openai.com/v1/models', {
    headers: { authorization: `Bearer ${credentials.access_token}` },
    signal: AbortSignal.timeout(30_000), redirect: 'error',
  });
  if (!response.ok) { await response.body?.cancel(); throw new Error(`Model discovery failed (HTTP ${response.status}).`); }
  const body = await response.json() as { models?: { slug: string; display_name: string; visibility: string }[] };
  if (!Array.isArray(body.models)) throw new Error('Unexpected SIWC model catalog.');
  return body.models.filter(model => model.visibility === 'list' && typeof model.slug === 'string');
}
