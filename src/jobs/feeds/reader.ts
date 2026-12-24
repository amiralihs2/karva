import { setTimeout as sleep } from 'node:timers/promises';
import { SourceError } from '../boards.ts';
import { type FeedContext, FeedRefused } from './types.ts';

const accept = 'application/json, application/xml;q=0.9, text/xml;q=0.9, text/html;q=0.8, */*;q=0.5';
const timeout = 20_000, defaultBytes = 15_000_000;

/** A few German sites still send Latin-1; every other name is read as UTF-8. */
function decode(body: Buffer, type: string) {
  const named = type.match(/charset\s*=\s*"?([\w-]{1,30})/i)?.[1] ?? body.toString('latin1', 0, 1024).match(/(?:charset|encoding)\s*=\s*["']?([\w-]{1,30})/i)?.[1] ?? '';
  return new TextDecoder(/^(?:iso-8859-1|iso-8859-15|latin1|windows-1252)$/i.test(named) ? named : 'utf-8').decode(body);
}

/**
 * Reads the fixed career sites politely: one request at a time per host with a pause after each, no redirects, and a time and size limit.
 * A host that answers 401, 403 or 429 gets no further request from this reader. Hosts with the same `server` count as one.
 */
export function createFeedReader(options: { signal: AbortSignal; fetch?: typeof fetch; pause?: number }): FeedContext['read'] {
  const { signal, fetch: transport = fetch, pause = 1000 } = options;
  const lines = new Map<string, Promise<unknown>>(), ready = new Map<string, number>(), refused = new Set<string>();
  async function get(url: URL, type: string, maxBytes: number, key: string) {
    const limit = AbortSignal.timeout(timeout);
    try {
      const response = await transport(url.href, { headers: { accept: type, 'user-agent': 'Karva/1.0' }, redirect: 'error', signal: AbortSignal.any([signal, limit]) });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        if ([401, 403, 429].includes(response.status)) { refused.add(key); throw new FeedRefused('The site does not want to be read right now. Karva leaves it alone for a while.'); }
        throw new SourceError(response.status === 404 ? 'There is no job feed at this address.' : `The site did not answer correctly (HTTP ${response.status}).`, response.status);
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of response.body ?? []) {
        if ((size += chunk.byteLength) > maxBytes) throw new SourceError('The answer was too large to read.');
        chunks.push(chunk);
      }
      return decode(Buffer.concat(chunks), response.headers.get('content-type') ?? '');
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof SourceError || error instanceof FeedRefused) throw error;
      throw new SourceError(limit.aborted ? 'The site took too long to answer.' : 'The site could not be reached.');
    }
  }
  return async (address, { accept: type = accept, maxBytes = defaultBytes, server } = {}) => {
    signal.throwIfAborted();
    const url = URL.parse(address);
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.port || !/\.[a-z][a-z\d-]*$/i.test(url.hostname)) throw new SourceError('This career page address is not valid.');
    const key = server ?? url.host, before = lines.get(key);
    const mine = (async () => {
      await before?.catch(() => {});
      signal.throwIfAborted();
      if (refused.has(key)) throw new FeedRefused('The site does not want to be read right now. Karva leaves it alone for a while.');
      const wait = (ready.get(key) ?? 0) - Date.now();
      if (wait > 0) await sleep(wait, undefined, { signal }).catch(() => signal.throwIfAborted());
      try { return await get(url, type, maxBytes, key); } finally { ready.set(key, Date.now() + pause); }
    })();
    lines.set(key, mine);
    return mine;
  };
}
