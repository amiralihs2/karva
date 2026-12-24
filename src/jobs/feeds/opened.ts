import { SourceError } from '../boards.ts';
import type { Posting } from '../types.ts';
import { type Feed, type FeedContext, FeedRefused } from './types.ts';

const day = 86_400_000;
/** One job page. `fit` 0: only used when it was opened before. `open` returns {} for a page that shows there is no open job, and undefined when it says nothing, like a maintenance page. */
export type Page = { url: string; version: string; fit: number; open(): Promise<{ posting?: Posting } | undefined> };

/**
 * Opens each page once, the best fitting ones first. Unusable pages only rest for a while and then come last, so neither a short maintenance hides jobs forever nor do a few bad pages block the others.
 * Three failures in a row stop the run. A refusal stops it at once and gives all job pages of the site a day of rest, but what is known already still counts.
 */
export async function openPages(feed: Feed, { cache, signal, now, waiting, refused }: FeedContext, pages: Page[], limit: number) {
  const found = new Map<string, Posting>(), closed = new Set<string>(), queue: (Page & { again: boolean })[] = [], at = now.getTime();
  // Pages that failed and are asked again tomorrow: until then nobody knows whether their job is closed.
  let resting = 0;
  const over = (posting: Posting) => !!posting.closesAt && Date.parse(posting.closesAt) < at;
  // An entry without a title is no job: it says until when the page is left alone, and maybe that its deadline is over.
  const rest = (url: string, version: string, days: number, description = '') => cache.set(url, version, { source: feed.id, sourceId: url, url, title: '', company: '', location: '', remote: false, description, closesAt: new Date(at + days * day).toISOString() });
  const paused = cache.get(feed.url, 'job pages');
  for (const page of pages) {
    const known = cache.get(page.url, page.version);
    if (known?.title && !over(known)) { found.set(page.url, known); continue; }
    if (known?.title || known?.description === 'closed') closed.add(page.url);
    if (page.fit > 0 && known?.description === 'failed' && !over(known)) resting++;
    if (page.fit > 0 && (!known || over(known))) queue.push({ ...page, again: !!known });
  }
  queue.sort((a, b) => Number(a.again) - Number(b.again) || b.fit - a.fit);
  let read = 0, failures = 0, problem: unknown, left = queue.length + resting;
  waiting?.(left);
  for (const { url, version, open } of paused && !over(paused) ? [] : queue.slice(0, limit)) {
    signal.throwIfAborted();
    try {
      const page = await open();
      // Asked again tomorrow, because the next page may be just as empty today.
      if (!page) { rest(url, version, 1, 'failed'); throw new SourceError('The site sent an answer that Karva cannot read.'); }
      waiting?.(--left);
      read++; failures = 0; closed.delete(url);
      if (page.posting && !over(page.posting)) { cache.set(url, version, page.posting); found.set(url, page.posting); }
      else if (page.posting) { rest(url, version, 14, 'closed'); closed.add(url); } else rest(url, version, 14);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof FeedRefused) { rest(url, version, 1, 'failed'); rest(feed.url, 'job pages', 1); refused?.(); return { found, closed, problem: error }; }
      if (!(error instanceof SourceError)) throw error;
      if (error.status === 404 || error.status === 410) { rest(url, version, 14); waiting?.(--left); continue; }
      problem = error;
      if (++failures >= 3) break;
    }
  }
  return { found, closed, problem: read ? undefined : problem };
}
