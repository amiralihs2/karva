import type { Posting } from '../types.ts';

/** Career sites and job platforms read through a fixed, checked list of hosts. Users cannot add hosts here. */
export const feedKinds = ['successfactors', 'dvinci', 'teamtailor', 'syndication', 'jobposting', 'eightfold', 'bmw', 'phenom', 'germantechjobs'] as const;
export type FeedKind = typeof feedKinds[number];
export type FeedGroup = 'company' | 'research' | 'health' | 'platform';
export type Feed = {
  /** Stable, matches slugPattern; stored as the slug of a Company whose provider is 'feed'. */
  id: string; name: string; kind: FeedKind; group: FeedGroup;
  /** Exact https address the reader starts from; redirects are refused. */
  url: string;
  /** Hours between two readings; the site is left alone in between. */
  every: number;
  /** The reading is only the newest hits of a search, so a job missing in it is not closed. */
  partial?: boolean;
  /** Sites on one server share one queue: requests, pauses and refusals count for all of them. */
  server?: string;
  /** Extra fixed details one reader needs, e.g. the country when a feed names only the town. */
  options?: Record<string, string>;
};
export type PageCache = { get(url: string, version: string): Posting | null | undefined; set(url: string, version: string, posting: Posting | null): void };
export type FeedContext = {
  signal: AbortSignal; now: Date;
  /** One request at a time per host, or per `server` when several hosts share one, with a pause, size limit, timeout, no redirects. Throws FeedRefused on 401, 403 and 429. */
  read(url: string, options?: { accept?: string; maxBytes?: number; server?: string }): Promise<string>;
  /** Opened job pages by address and version (lastmod), so no page is opened twice; see openPages for unusable ones. */
  cache: PageCache;
  /** Cheap check of a title or address against the user's tracks, before a job page is opened. 0 or false: no; a higher number fits better and is opened first. */
  wants(title: string): boolean | number;
  /** Search words from the tracks for sites that must be asked, most useful first. */
  queries: string[];
  /** Told by openPages: how many fitting job pages stay unopened for a later search. The user reads it, and jobs missing in such a reading do not count as closed. */
  waiting?(pages: number): void;
  /** Told by openPages: the site refused a job page. What was read counts, but the whole site is left alone for a day. */
  refused?(): void;
};
export type FeedReader = (feed: Feed, context: FeedContext) => Promise<Posting[]>;
export class FeedRefused extends Error {}
