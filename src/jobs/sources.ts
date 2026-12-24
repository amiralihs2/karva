import { createHash } from 'node:crypto';
import type { SearchTrack } from '../domain.ts';
import type { BoardProvider, Company, JobSettings, Posting, SourceReport } from './types.ts';
import { createReader, list, parseJson, posting, readBoard, type Reader, row, rows, SourceError, str } from './boards.ts';
import { createFeedReader } from './feeds/reader.ts';
import { feedReaders, feeds as knownFeeds } from './feeds/registry.ts';
import { type Feed, type FeedGroup, type FeedKind, FeedRefused, type FeedReader, type PageCache } from './feeds/types.ts';
import { relevance, titleFit, wantedTown } from './filter.ts';
import { htmlToText } from './text.ts';

type Keys = { appId: string; appKey: string };
const present = (postings: (Posting | undefined)[]) => postings.filter((entry) => entry !== undefined);
const unique = (postings: Posting[]) => [...new Map(postings.map((entry) => [entry.sourceId, entry])).values()];
const safeMessage = (error: unknown) => error instanceof SourceError ? error.message : 'The site sent an answer that Karva cannot read.';

const withoutBrackets = (text: string) => text.replace(/\([^()]*\)/g, ' ').replace(/\s+/g, ' ').trim();
/** Search texts for sources that need one: every track's title first, then the kind of job, then keywords. `main` counts the texts before the keywords. */
function queries(tracks: SearchTrack[], limit: number, german: boolean) {
  const kinds = new Set(tracks.flatMap((track) => track.employmentTypes));
  const main = [
    ...tracks.map((track) => track.title),
    ...(kinds.has('Working student') ? [german ? 'Werkstudent Data' : 'working student'] : []), ...(kinds.has('Internship') ? [german ? 'Praktikum Data' : 'internship'] : []),
    ...(german ? tracks.map((track) => track.titleDe ?? '') : []),
  ];
  const distinct = (all: string[]) => [...new Map(all.map(withoutBrackets).filter(Boolean).map((text) => [text.toLowerCase(), text])).values()].slice(0, limit);
  return { titles: distinct(tracks.map((track) => track.title)), main: distinct(main), all: distinct([...main, ...[0, 1, 2].flatMap((index) => tracks.map((track) => track.keywords[index] ?? ''))]) };
}

/** Runs the queries together; the source only fails when none of them worked. */
async function each<T>(searches: T[], run: (search: T) => Promise<Posting[]>) {
  const results = await Promise.allSettled(searches.map(run)), failed = results.filter((result) => result.status === 'rejected');
  if (failed.length && failed.length === results.length) throw failed[0]!.reason;
  return unique(results.flatMap((result) => result.status === 'fulfilled' ? result.value : []));
}

async function arbeitnow(read: Reader, maxAgeDays: number) {
  const oldest = Date.now() - maxAgeDays * 86_400_000, found: Posting[] = [];
  for (let page = 1; page <= 5; page++) {
    let body;
    try { body = row(parseJson(await read(`https://www.arbeitnow.com/api/job-board-api?page=${page}`))); } catch (error) {
      if (page > 1 && error instanceof SourceError) break;
      throw error;
    }
    const jobs = present(rows(body.data).map((job) => posting({
      source: 'arbeitnow', sourceId: str(job.slug), url: str(job.url), title: job.title, company: job.company_name, location: str(job.location), remote: job.remote === true,
      description: htmlToText(str(job.description)), postedAt: job.created_at,
    })));
    found.push(...jobs);
    // Newest first, so an old posting means that later pages are older still.
    if (!jobs.length || !str(row(body.links).next) || jobs.some((job) => job.postedAt && Date.parse(job.postedAt) < oldest)) break;
  }
  return unique(found);
}

async function himalayas(read: Reader, tracks: SearchTrack[]) {
  return each(queries(tracks, 7, false).all, async (q) => {
    const body = row(parseJson(await read(`https://himalayas.app/jobs/api/search?${new URLSearchParams({ q, country: 'DE', sort: 'recent' })}`)));
    return present(rows(body.jobs).map((job) => {
      const countries = Array.isArray(job.locationRestrictions) ? job.locationRestrictions.map(str).filter(Boolean) : [], others = countries.filter((country) => country !== 'Germany');
      // An empty list means open to everyone; long lists would fill the screen.
      const location = !countries.length ? 'Worldwide, including Germany' : others.length === countries.length ? countries.join('; ') : others.length > 3 ? `Germany and ${others.length} other countries` : ['Germany', ...others].join('; ');
      return posting({
        source: 'himalayas', sourceId: str(job.guid), url: str(job.applicationLink) || str(job.guid), title: job.title, company: job.companyName, location, remote: true,
        description: htmlToText(str(job.description) || str(job.excerpt)), postedAt: job.pubDate,
      });
    }));
  });
}

/** Every pair once, moving to the next text and the next town each time, so the first few pairs already touch all of both. */
function pairs(texts: string[], towns: string[]) {
  const gcd = (a: number, b: number): number => b ? gcd(b, a % b) : a;
  const a = texts.length, b = towns.length, block = a * b / gcd(a, b);
  return Array.from({ length: a * b }, (_, n) => ({ what: texts[n % a]!, where: towns[(n + Math.floor(n / block)) % b]!, distance: '20' }));
}

/**
 * At most eight requests for Adzuna and Jooble, because their free daily quotas are small. When every track names only towns, each request asks for one of them:
 * first until every text and every town had a turn, then the titles in further towns, then the rest. More than eight towns do not fit, so then all of Germany is asked.
 */
function townSearches(tracks: SearchTrack[]): { what: string; where?: string; distance?: string }[] {
  const limit = 8, { titles, main, all } = queries(tracks, limit, true), found = tracks.flatMap((track) => track.locations).map(wantedTown), towns = [...new Set(found.filter((town) => town !== undefined))];
  if (!towns.length || towns.length > limit || found.includes(undefined) || tracks.some((track) => !track.locations.length)) return all.map((what) => ({ what }));
  const searches = [...pairs(main, towns).slice(0, Math.max(main.length, towns.length)), ...pairs(titles, towns), ...all.flatMap((what) => towns.map((where) => ({ what, where, distance: '20' })))];
  return [...new Map(searches.map((search) => [`${search.what}|${search.where}`, search])).values()].slice(0, limit);
}

async function adzuna(read: Reader, tracks: SearchTrack[], maxAgeDays: number, keys: Keys) {
  try {
    return await each(townSearches(tracks), async (query) => {
      const search = new URLSearchParams({ app_id: keys.appId, app_key: keys.appKey, ...query, results_per_page: '50', max_days_old: String(maxAgeDays), sort_by: 'date' });
      const body = row(parseJson(await read(`https://api.adzuna.com/v1/api/jobs/de/search/1?${search}`)));
      return present(rows(body.results).map((job) => {
        const location = row(job.location), area = Array.isArray(location.area) ? location.area.map(str).filter(Boolean) : [];
        const name = str(location.display_name);
        return posting({
          source: 'adzuna', sourceId: str(job.id), url: str(job.redirect_url), title: job.title, company: row(job.company).display_name,
          location: area[0] && !name.includes(area[0]) ? [name, area[0]].filter(Boolean).join(', ') : name, remote: false, description: htmlToText(str(job.description)), postedAt: job.created,
        });
      }));
    });
  } catch (error) {
    if (error instanceof SourceError && (error.status === 401 || error.status === 403)) throw new SourceError('Adzuna did not accept the app ID or key. Check both.', error.status);
    throw error;
  }
}

/**
 * Jooble's official API for Germany. Its texts are short extracts, and `updated` is the only date it gives.
 * The key is part of the address, so an address must never reach an error, a report or a log.
 * One search after another, ending at the first problem: what was found until then counts.
 */
async function jooble(read: Reader, tracks: SearchTrack[], key: string) {
  const found: Posting[] = [];
  for (const [index, { what, where }] of townSearches(tracks).entries()) {
    try {
      const body = row(parseJson(await read(`https://de.jooble.org/api/${encodeURIComponent(key)}`, { keywords: what, location: where ?? 'Deutschland', ...(where ? { radius: '26' } : {}), page: '1' })));
      found.push(...present(rows(body.jobs).map((job) => posting({
        // The numbers are longer than JavaScript can hold exactly, so the one in the address is used when there is one.
        source: 'jooble', sourceId: str(job.link).match(/\/(?:desc|away|jdp)\/(-?\d+)/)?.[1] ?? str(job.id), url: str(job.link), title: job.title, company: job.company,
        location: str(job.location), remote: false, description: htmlToText(str(job.snippet)), postedAt: job.updated,
      }))));
    } catch (error) {
      if (index && error instanceof SourceError) break;
      if (error instanceof SourceError && (error.status === 401 || error.status === 403)) throw new SourceError('Jooble did not accept the key. It must be a key for Germany, from de.jooble.org.', error.status);
      if (error instanceof SourceError && error.status === 429) throw new SourceError('Jooble’s free limit for today is used up. Karva tries again later.', 429);
      if (error instanceof SourceError && error.status === 404) throw new SourceError('Jooble did not answer correctly (HTTP 404).', 404);
      throw error;
    }
  }
  return unique(found);
}

const hour = 3_600_000;
/** What was read before a search was stopped. The next search uses it, so no site is asked twice. `asked` is the key a job site was asked with. */
export type Finished = Map<string, { at: number; postings: Posting[]; company?: Company; waiting?: number; asked?: string }>;
/** One line for each group in the search report, in words for the user. */
export const feedReports: Record<FeedGroup, string> = { company: 'Career sites of companies', research: 'Universities and research', health: 'Health career sites', platform: 'Job platforms' };
export type Feeds = { list: Feed[]; readers: Partial<Record<FeedKind, FeedReader>> };
/**
 * Search words for sites that must be asked. They give only their newest hits and get only a few searches, so the narrow ones go first, one of each track in turn:
 * "Praktikum" alone has hundreds of hits at a large company, "Werkstudent Data" a handful of good ones.
 */
function feedQueries(tracks: SearchTrack[]) {
  const kinds = new Set(tracks.flatMap((track) => track.employmentTypes));
  const narrow = tracks.map((track) => {
    const text = [track.title, track.titleDe ?? '', ...track.keywords].join(' ').replace(/[^\p{L}\p{N}]+/gu, ' '), types = track.employmentTypes;
    const subjects = [...(/\b(?:data|daten)/i.test(text) ? ['Data'] : []), ...(/\b(?:ai|ki|llms?|machine learning|deep learning)\b/i.test(text) ? ['KI'] : [])];
    return [...(types.includes('Job') ? [withoutBrackets(track.title)] : []), ...subjects.flatMap((subject) => [...(types.includes('Working student') ? [`Werkstudent ${subject}`] : []), ...(types.includes('Internship') ? [`Praktikum ${subject}`] : [])])];
  });
  const turns = Array.from({ length: 5 }, (_, turn) => narrow.flatMap((texts) => texts[turn] ?? [])).flat();
  return [...new Set([...turns.slice(0, 4), ...(kinds.has('Working student') ? ['Werkstudent'] : []), ...(kinds.has('Internship') ? ['Praktikum'] : []), ...queries(tracks, 12, true).all])].slice(0, 10);
}
/** Changes when the tracks ask for something else, because a feed keeps only what fitted at the time. */
const tracksKey = (tracks: SearchTrack[]) => createHash('sha256').update(JSON.stringify(tracks.map(({ title, titleDe, keywords, locations, employmentTypes }) => [title, titleDe ?? '', keywords, locations, employmentTypes]).sort())).digest('hex').slice(0, 16);
const isPaused = (company: Company, now: number) => !!company.pausedUntil && Date.parse(company.pausedUntil) > now;
/** Only a problem that passes by itself shortens the interval. New tracks do not: some of these lists are megabytes long. */
function feedDue(company: Company, feed: Feed, now: number) {
  if (isPaused(company, now)) return false;
  return !company.checkedAt || Math.abs(now - Date.parse(company.checkedAt)) >= (company.error && company.retry ? Math.min(feed.every, 1) : feed.every) * hour;
}
const passes = (error: unknown) => error instanceof SourceError && (error.status ? error.status === 408 || error.status >= 500 : /could not be reached|too long/.test(error.message));

/** Sites that share a system or a server are read one after another; only the generic page reader, whose other sites have nothing in common, works on a few at a time. */
const lanes = ({ server, kind }: Feed) => !server && kind === 'jobposting' ? 4 : 1;
const feedLimit = 4 * 60_000;
/** Here a page only adds the date, so a page that waits hides no job. */
const listsAll = (kind: FeedKind) => kind === 'successfactors' || kind === 'syndication';
type FeedResult = { company: Company; feed: Feed; postings: Posting[]; waiting: number };
async function readFeeds(companies: Company[], options: { tracks: SearchTrack[]; signal: AbortSignal; now: Date; feeds: Feeds; budget: number; cache: PageCache; finished: Finished; fetch?: typeof fetch }) {
  const { tracks, signal, now, feeds, cache, finished } = options, key = tracksKey(tracks), at = now.getTime(), results: FeedResult[] = [], queues = new Map<string, { company: Company; feed: Feed; reader: FeedReader }[]>(), refused = new Set<string>();
  let left = 0, later = 0;
  for (const company of companies) {
    const feed = feeds.list.find((entry) => entry.id === company.slug), reader = feed && feeds.readers[feed.kind], ready = finished.get(company.id);
    if (!feed || !reader) continue;
    if (ready?.company && !feedDue(ready.company, feed, at)) results.push({ company: ready.company, feed, postings: ready.postings, waiting: ready.waiting ?? 0 });
    else if (feedDue(company, feed, at)) { left++; const line = feed.server ?? feed.kind; queues.set(line, [...queues.get(line) ?? [], { company, feed, reader }]); continue; }
    const last = ready?.company ?? company;
    if (last.checkedFor !== key && !isPaused(last, at)) later++;
  }
  if (!left) return { results, left, later };
  const limit = AbortSignal.any([signal, AbortSignal.timeout(options.budget)]), read = createFeedReader({ signal: limit, ...(options.fetch ? { fetch: options.fetch } : {}) });
  const words = feedQueries(tracks), wants = (title: string) => titleFit(title, tracks);
  async function one({ company, feed, reader }: { company: Company; feed: Feed; reader: FeedReader }) {
    const { error: _, pausedUntil: __, retry: ___, ...known } = company, own = AbortSignal.any([limit, AbortSignal.timeout(feedLimit)]);
    let unopened = 0, closedDoor = false;
    const done = (result: Partial<Company>, postings: Posting[]) => {
      const checked = { ...known, checkedAt: now.toISOString(), checkedFor: key, ...result }, waiting = result.error || listsAll(feed.kind) ? 0 : unopened;
      finished.set(company.id, { at, postings, company: checked, waiting }); results.push({ company: checked, feed, postings, waiting }); left--;
    };
    const pausedUntil = new Date(at + 24 * hour).toISOString(), pause = () => done({ error: 'The site refused the request. Karva leaves it alone for a day.', pausedUntil }, []);
    if (feed.server && refused.has(feed.server)) return pause();
    try {
      const found = await stoppable(own, reader(feed, { signal: own, now, cache, wants, waiting: (count) => { unopened = count; }, refused: () => { closedDoor = true; }, queries: words, read: (url, request) => { own.throwIfAborted(); return read(url, request); } }));
      const mine = `${feed.id}:`, site = feed.group === 'platform';
      const postings = unique(found.map(({ companyId: _, ...entry }) => ({ ...entry, source: feed.name, sourceId: entry.sourceId.startsWith(mine) ? entry.sourceId : mine + entry.sourceId, company: entry.company || (site ? '' : feed.name), ...(site ? {} : { companyId: company.id }) })));
      if (closedDoor && feed.server) refused.add(feed.server);
      done({ openJobs: postings.length, partial: feed.partial || !listsAll(feed.kind) && (closedDoor || unopened > 0) || undefined, ...(closedDoor ? { pausedUntil } : {}) }, postings);
    } catch (error) {
      // Out of time or cancelled: nothing is wrong with this site, so it simply stays first in line.
      if (limit.aborted) return;
      if (error instanceof FeedRefused) { if (feed.server) refused.add(feed.server); pause(); }
      else done({ error: own.aborted ? 'The site took too long to answer.' : safeMessage(error), ...(own.aborted || passes(error) ? { retry: true } : {}) }, []);
    }
  }
  await Promise.all([...queues.values()].flatMap((all) => {
    // The one that waited longest goes first, so a short search never forgets a site.
    const queue = all.sort((a, b) => (a.company.checkedAt ?? '').localeCompare(b.company.checkedAt ?? ''));
    return Array.from({ length: Math.min(lanes(queue[0]!.feed), queue.length) }, async () => { for (let next = queue.shift(); next && !limit.aborted; next = queue.shift()) await one(next); });
  }));
  return { results, left, later };
}
/** Ends with the signal, even when the work ignores it. */
function stoppable<T>(signal: AbortSignal, work: Promise<T>) {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

export type CollectOptions = {
  settings: JobSettings; tracks: SearchTrack[]; companies: Company[]; signal: AbortSignal; fetch?: typeof fetch; adzuna?: Keys;
  /** Only passed when Jooble may be asked again. */
  jooble?: string; now?: Date; cache?: PageCache; finished?: Finished; feeds?: Feeds;
  /** Time for all career sites together, in milliseconds; the rest waits for the next search. */
  feedBudget?: number;
};
export type Collected = {
  postings: Posting[]; reports: SourceReport[]; companies: Company[];
  /** Followed companies without a complete reading this time, because it was not due, failed or showed only a part; a job missing there may be open. */
  unread: Set<string>;
  /** Career sites that were due but did not fit into the time. */
  left: number;
  /** Career sites last read for other search tracks, whose time has not come yet. */
  later: number;
  /** Job pages that wait for a later search, by site. */
  waiting: { name: string; pages: number }[];
};
type Board = Company & { provider: BoardProvider };
const readingFailed = (companies: Company[]) => {
  const names = companies.slice(0, 5).map((company) => company.name).join(', ') + (companies.length > 5 ? ` and ${companies.length - 5} more` : '');
  return companies.length ? { error: `Could not read ${companies.length === 1 ? 'the career page' : 'the career pages'} of ${names}.` } : {};
};

/**
 * Reads every enabled source at the same time. A source that fails is reported and never stops the others; only an abort does.
 * Reports use the same names as Posting.source: the job sites, and the career-page system for company boards. Feeds get one report for each group, see feedReports.
 */
export async function collect(options: CollectOptions): Promise<Collected> {
  const { settings, companies, signal, finished = new Map() as Finished, now = new Date() } = options, tracks = options.tracks.filter((track) => track.enabled);
  const read = createReader(options);
  // The subject comes first; words like "Werkstudent" would let every student job of a large company push out the data jobs.
  const keywords = tracks.flatMap((track) => [track.title, track.titleDe ?? '', ...track.keywords]), approved = tracks.map((track) => ({ ...track, approved: true as const }));
  const fit = (posting: Posting) => relevance(posting, approved, { maxAgeDays: settings.maxAgeDays })?.score ?? 0;
  async function site(source: string, run: () => Promise<Posting[]>): Promise<{ postings: Posting[]; report: SourceReport }> {
    try {
      const postings = await run();
      signal.throwIfAborted();
      return { postings, report: { source, status: 'ok', fetched: postings.length, kept: 0 } };
    } catch (error) {
      signal.throwIfAborted();
      return { postings: [], report: { source, status: 'failed', fetched: 0, kept: 0, error: safeMessage(error) } };
    }
  }
  async function board(company: Board): Promise<{ company: Company; postings: Posting[] }> {
    const { error: _, ...known } = company, checkedAt = new Date().toISOString();
    try {
      const { postings, open } = await readBoard(company, company, read, keywords, fit);
      return { company: { ...known, checkedAt, openJobs: open }, postings };
    } catch (error) {
      signal.throwIfAborted();
      return { company: { ...known, checkedAt, error: safeMessage(error) }, postings: [] };
    }
  }
  async function askJooble(key: string) {
    const ready = finished.get('jooble'), at = now.getTime();
    if (ready?.asked === key && Math.abs(at - ready.at) < 6 * hour) return ready.postings;
    const postings = await jooble(read, tracks, key);
    finished.set('jooble', { at, postings, asked: key });
    return postings;
  }
  const wanted = settings.sources.companies ? companies.filter((company) => company.enabled) : [], own = wanted.filter((company): company is Board => company.provider !== 'feed');
  const [sites, boards, feeds] = await Promise.all([
    Promise.all([
      ...(settings.sources.arbeitnow ? [site('arbeitnow', () => arbeitnow(read, settings.maxAgeDays))] : []),
      ...(settings.sources.himalayas ? [site('himalayas', () => himalayas(read, tracks))] : []),
      ...(settings.sources.adzuna && options.adzuna ? [site('adzuna', () => adzuna(read, tracks, settings.maxAgeDays, options.adzuna!))] : []),
      ...(settings.sources.jooble && options.jooble ? [site('jooble', () => askJooble(options.jooble!))] : []),
    ]),
    Promise.all(own.map(board)),
    readFeeds(wanted.filter((company) => company.provider === 'feed'), {
      tracks, signal, now, finished, feeds: options.feeds ?? { list: knownFeeds, readers: feedReaders }, budget: options.feedBudget ?? 6 * 60_000,
      cache: options.cache ?? { get: () => undefined, set: () => {} }, ...(options.fetch ? { fetch: options.fetch } : {}),
    }),
  ]);
  signal.throwIfAborted();
  const reports = sites.map((entry) => entry.report);
  const report = (source: string, entries: { company: Company; postings: Posting[] }[]) => {
    const failed = entries.filter((entry) => entry.company.error);
    reports.push({ source, status: failed.length === entries.length ? 'failed' : 'ok', fetched: entries.reduce((sum, entry) => sum + entry.postings.length, 0), kept: 0, ...readingFailed(failed.map((entry) => entry.company)) });
  };
  for (const provider of new Set(own.map((company) => company.provider))) report(provider, boards.filter((entry) => entry.company.provider === provider));
  for (const group of new Set(feeds.results.map((entry) => entry.feed.group))) report(feedReports[group], feeds.results.filter((entry) => entry.feed.group === group));
  const checked = new Map([...boards, ...feeds.results].map((entry) => [entry.company.id, entry.company]));
  return {
    postings: [...sites, ...boards, ...feeds.results].flatMap((entry) => entry.postings), reports, companies: companies.map((company) => checked.get(company.id) ?? company),
    unread: new Set(wanted.filter((company) => { const now = checked.get(company.id); return !now || now.error || now.partial; }).map((company) => company.id)), left: feeds.left, later: feeds.later,
    waiting: feeds.results.filter((entry) => entry.waiting).map((entry) => ({ name: entry.feed.name, pages: entry.waiting })).sort((a, b) => b.pages - a.pages),
  };
}
