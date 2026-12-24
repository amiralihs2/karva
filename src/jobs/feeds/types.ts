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
  /** Extra fixed details one reader needs, e.g. the country when a feed names only the town. */
  options?: Record<string, string>;
};
export type PageCache = { get(url: string, version: string): Posting | null | undefined; set(url: string, version: string, posting: Posting | null): void };
export type FeedContext = {
  signal: AbortSignal; now: Date;
  /** One request at a time per host with a pause, size limit, timeout, no redirects. Throws FeedRefused on 401, 403 and 429. */
  read(url: string, options?: { accept?: string; maxBytes?: number }): Promise<string>;
  /** Opened job pages by address and version (lastmod), so no page is opened twice. null: opened, not usable. */
  cache: PageCache;
  /** Cheap check of a title or address against the user's tracks, before a job page is opened. */
  wants(title: string): boolean;
  /** Search words from the tracks for sites that must be asked, most useful first. */
  queries: string[];
};
export type FeedReader = (feed: Feed, context: FeedContext) => Promise<Posting[]>;
export class FeedRefused extends Error {}
