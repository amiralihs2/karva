import { boardAgeDays } from './filter.ts';
import { type BoardProvider, type Posting, slugPattern } from './types.ts';
import { htmlToText } from './text.ts';

type Board = { provider: BoardProvider; slug: string };
type Row = Record<string, unknown>;
/** With a body the request is a POST with JSON. */
export type Reader = (url: string, body?: unknown) => Promise<string>;

/** Its message is written for the user and never contains an address, a key or a response body. */
export class SourceError extends Error {
  constructor(message: string, public status?: number) { super(message); }
}

const maxBytes = 15_000_000, timeout = 20_000;

/** Requests for one search: at most five at a time, with a time and size limit for each. */
export function createReader(options: { signal: AbortSignal; fetch?: typeof fetch }): Reader {
  const { signal, fetch: transport = fetch } = options;
  const waiting: (() => void)[] = [];
  let active = 0;
  async function get(url: string, body?: unknown) {
    const limit = AbortSignal.timeout(timeout);
    try {
      const response = await transport(url, { headers: { accept: 'application/json, application/xml;q=0.9, text/xml;q=0.9', 'user-agent': 'Karva/1.0', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }), redirect: 'error', signal: AbortSignal.any([signal, limit]) });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new SourceError(response.status === 404 ? 'There is no job feed at this address.' : response.status === 429 ? 'Too many requests for now. Karva tries again at the next search.' : `The site did not answer correctly (HTTP ${response.status}).`, response.status);
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of response.body ?? []) {
        if ((size += chunk.byteLength) > maxBytes) throw new SourceError('The answer was too large to read.');
        chunks.push(chunk);
      }
      return new TextDecoder().decode(Buffer.concat(chunks));
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof SourceError) throw error;
      throw new SourceError(limit.aborted ? 'The site took too long to answer.' : 'The site could not be reached.');
    }
  }
  return async (url, body) => {
    signal.throwIfAborted();
    // A finished request hands its place straight to the next one, so the count never exceeds the limit.
    if (active >= 5) await new Promise<void>((resolve) => waiting.push(resolve)); else active++;
    try { signal.throwIfAborted(); return await get(url, body); } finally { const next = waiting.shift(); if (next) next(); else active--; }
  };
}

const unreadable = () => new SourceError('The site sent an answer that Karva cannot read.');
export function parseJson(body: string): unknown {
  try { return JSON.parse(body); } catch { throw unreadable(); }
}
export const row = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
export const list = (value: unknown): Row[] => Array.isArray(value) ? value.map(row) : [];
export const str = (value: unknown) => typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
/** The rows of a feed, or an error when the feed has changed its format. */
export function rows(value: unknown): Row[] {
  if (!Array.isArray(value)) throw unreadable();
  return value.map(row);
}

/** Accepts ISO text and Unix time in seconds or milliseconds. */
export function isoDate(value: unknown): string | undefined {
  const time = typeof value === 'number' ? value * (value < 1e11 ? 1000 : 1) : typeof value === 'string' && /^\d{4}-\d\d-\d\d/.test(value) ? Date.parse(value) : NaN;
  const date = new Date(time);
  return Number.isFinite(date.getTime()) && date.getUTCFullYear() >= 2000 && date.getUTCFullYear() < 2100 ? date.toISOString() : undefined;
}

const cut = (text: string, length: number) => text.slice(0, length).replace(/[\ud800-\udbff]$/, '').trim();

/** Joins places without repeating "Berlin" next to "Berlin, Germany". Every place is compared with every other, so their number is limited. */
export function places(values: unknown[]): string {
  const all = new Map<string, Set<string>>();
  for (const value of values) {
    const name = str(value).slice(0, 200).replace(/\s+/g, ' ').trim();
    if (name && !all.has(name)) all.set(name, new Set(name.toLowerCase().split(/[,;|]/).map((part) => part.trim())));
    if (all.size >= 50) break;
  }
  const entries = [...all.values()];
  return [...all].filter(([, mine], index) => !entries.some((theirs, at) => at !== index && [...mine].every((part) => theirs.has(part)) && (theirs.size > mine.size || at < index))).map(([name]) => name).join('; ');
}

/** One checked posting; undefined when the essentials are missing or the link is not a web address. */
export function posting(input: Omit<Posting, 'postedAt' | 'title' | 'company'> & { title: unknown; company: unknown; postedAt?: unknown }): Posting | undefined {
  const { postedAt, title, company, ...rest } = input;
  if (!/^https?:$/.test(URL.parse(rest.url)?.protocol ?? '')) return;
  const date = isoDate(postedAt), name = cut(htmlToText(str(title)).replace(/\s+/g, ' '), 200);
  if (!name || !rest.sourceId) return;
  return { ...rest, title: name, company: cut(htmlToText(str(company)).replace(/\s+/g, ' '), 200), location: cut(rest.location, 600), description: cut(rest.description, 12_000), ...(date ? { postedAt: date } : {}) };
}

const pathHosts: Record<string, { provider: BoardProvider; prefix?: RegExp }> = {
  'boards.greenhouse.io': { provider: 'greenhouse' }, 'job-boards.greenhouse.io': { provider: 'greenhouse' },
  'boards.eu.greenhouse.io': { provider: 'greenhouse' }, 'job-boards.eu.greenhouse.io': { provider: 'greenhouse' },
  'boards-api.greenhouse.io': { provider: 'greenhouse', prefix: /^\/v1\/boards(?=\/)/ },
  'jobs.lever.co': { provider: 'lever' }, 'jobs.eu.lever.co': { provider: 'lever' },
  'api.lever.co': { provider: 'lever', prefix: /^\/v0\/postings(?=\/)/ }, 'api.eu.lever.co': { provider: 'lever', prefix: /^\/v0\/postings(?=\/)/ },
  'jobs.ashbyhq.com': { provider: 'ashby' }, 'api.ashbyhq.com': { provider: 'ashby', prefix: /^\/posting-api\/job-board(?=\/)/ },
  'careers.smartrecruiters.com': { provider: 'smartrecruiters' }, 'jobs.smartrecruiters.com': { provider: 'smartrecruiters' },
  'api.smartrecruiters.com': { provider: 'smartrecruiters', prefix: /^\/v1\/companies(?=\/)/ },
};

/** Recognises the public career-page addresses of the supported systems; anything else is undefined. */
export function parseBoardUrl(url: string): Board | undefined {
  const text = url.trim(), parsed = URL.parse(/^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`);
  if (!parsed || !/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password || parsed.port) return;
  const found = (provider: BoardProvider, slug?: string | null): Board | undefined => slug && slugPattern.test(slug) ? { provider, slug } : undefined;
  const subdomain = parsed.hostname.match(/^([^.]+)\.(?:(jobs\.personio\.(?:de|com))|recruitee\.com)$/);
  if (subdomain) return !subdomain[2] && ['www', 'api', 'app', 'support', 'docs', 'help', 'careers', 'jobs'].includes(subdomain[1]!) ? undefined : found(subdomain[2] ? 'personio' : 'recruitee', subdomain[1]);
  const host = Object.hasOwn(pathHosts, parsed.hostname) ? pathHosts[parsed.hostname] : undefined;
  if (!host || host.prefix && !host.prefix.test(parsed.pathname)) return;
  const path = host.prefix ? parsed.pathname.replace(host.prefix, '') : parsed.pathname;
  if (host.provider === 'greenhouse' && /^\/embed(\/|$)/.test(path)) return found('greenhouse', parsed.searchParams.get('for'));
  if (host.provider === 'smartrecruiters' && /^\/oneclick-ui\//.test(path)) return found('smartrecruiters', path.match(/^\/oneclick-ui\/company\/([^/]+)/)?.[1]);
  return found(host.provider, path.split('/')[1]);
}

export function boardLink({ provider, slug }: Board): string {
  return {
    greenhouse: `https://boards.greenhouse.io/${slug}`, lever: `https://jobs.lever.co/${slug}`, ashby: `https://jobs.ashbyhq.com/${slug}`,
    personio: `https://${slug}.jobs.personio.de/`, smartrecruiters: `https://careers.smartrecruiters.com/${slug}`, recruitee: `https://${slug}.recruitee.com/`,
  }[provider];
}

/** Tries the second address only when the first says "not found". */
async function firstFound(read: Reader, urls: string[]) {
  for (const [index, url] of urls.entries()) {
    try { return await read(url); } catch (error) { if (index === urls.length - 1 || !(error instanceof SourceError) || error.status !== 404) throw error; }
  }
  throw unreadable();
}

type Draft = Parameters<typeof posting>[0];
type Context = { read: Reader; slug: string; make: (id: unknown, input: Omit<Draft, 'source' | 'sourceId' | 'company' | 'companyId'>) => Posting | undefined; keywords: string[]; fit?: Fit };
/** How well a title and place fit the search, before the text is known; 0 when they do not. */
export type Fit = (posting: Posting) => number;
type Found = { postings: (Posting | undefined)[]; open?: number };

async function greenhouse({ read, slug, make }: Context): Promise<Found> {
  // EU boards (job-boards.eu.greenhouse.io) are served by this same host.
  const jobs = rows(row(parseJson(await read(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`))).jobs);
  return { postings: jobs.map((job) => {
    const location = places([row(job.location).name, ...list(job.offices).map((office) => str(office.location) || str(office.name))]);
    return make(job.id, { url: str(job.absolute_url), title: job.title, location, remote: /\bremote\b/i.test(str(row(job.location).name)), description: htmlToText(str(job.content)), postedAt: job.first_published ?? job.updated_at });
  }) };
}

async function lever({ read, slug, make }: Context): Promise<Found> {
  const jobs = rows(parseJson(await firstFound(read, ['api.lever.co', 'api.eu.lever.co'].map((host) => `https://${host}/v0/postings/${slug}?mode=json`))));
  return { postings: jobs.map((job) => {
    const categories = row(job.categories), locations = Array.isArray(categories.allLocations) ? categories.allLocations : [];
    const parts = [job.description, ...list(job.lists).map((part) => `<h3>${str(part.text)}</h3><ul>${str(part.content)}</ul>`), job.additional];
    // The country code belongs to the main location, which alone can be just "HQ".
    const country = str(job.country) === 'DE' && !/germany|deutschland/i.test(str(categories.location)) ? 'Germany' : '';
    return make(job.id, {
      url: str(job.hostedUrl), title: job.text, location: places([[str(categories.location), country].filter(Boolean).join(', '), ...locations]), remote: str(job.workplaceType) === 'remote',
      description: parts.map((part) => htmlToText(str(part))).filter(Boolean).join('\n\n'), postedAt: job.createdAt,
    });
  }) };
}

async function ashby({ read, slug, make }: Context): Promise<Found> {
  const jobs = rows(row(parseJson(await read(`https://api.ashbyhq.com/posting-api/job-board/${slug}`))).jobs).filter((job) => job.isListed !== false);
  const place = (job: Row) => {
    const name = str(job.location), country = str(row(row(job.address).postalAddress).addressCountry);
    return country && !name.toLowerCase().includes(country.toLowerCase()) ? [name, country].filter(Boolean).join(', ') : name;
  };
  return { postings: jobs.map((job) => make(job.id, {
    url: str(job.jobUrl), title: job.title, location: places([place(job), ...list(job.secondaryLocations).map(place)]),
    // "isRemote" is also true for hybrid jobs.
    remote: str(job.workplaceType) ? str(job.workplaceType) === 'Remote' : job.isRemote === true,
    description: htmlToText(str(job.descriptionHtml) || str(job.descriptionPlain)), postedAt: job.publishedAt,
  })) };
}

/** Positions from Personio's XML. CDATA is escaped first, so HTML inside it can never look like feed structure. */
function personioPositions(xml: string) {
  if (!/<workzag-jobs\b/.test(xml)) throw unreadable();
  const safe = xml.replace(/<!\[CDATA\[([\s\S]*?)(?:\]\]>|$)/g, (_, html: string) => html.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
  const all = (text: string, tag: string) => text.split(`<${tag}>`).slice(1).map((part) => part.split(`</${tag}>`)[0]!);
  const plain = (text = '') => htmlToText(text).replace(/\s+/g, ' ');
  return all(safe, 'position').map((position) => {
    const sections = all(position, 'jobDescription').map((section) => [plain(all(section, 'name')[0]), htmlToText((all(section, 'value')[0] ?? '').trim())].filter(Boolean).join('\n'));
    const head = position.split('<jobDescriptions>')[0]!;
    return { id: plain(all(head, 'id')[0]), name: plain(all(head, 'name')[0]), offices: all(head, 'office').map(plain), createdAt: plain(all(position, 'createdAt')[0]), description: sections.filter(Boolean).join('\n\n') };
  });
}

async function personio({ read, slug, make }: Context): Promise<Found> {
  let host = `https://${slug}.jobs.personio.de`;
  const feed = await read(`${host}/xml`).catch((error: unknown) => {
    if (!(error instanceof SourceError) || error.status !== 404) throw error;
    return read(`${host = `https://${slug}.jobs.personio.com`}/xml`);
  });
  const positions = personioPositions(feed);
  // Texts exist only in the languages the company filled in, and the default feed leaves the others empty.
  for (const language of ['en', 'de']) {
    if (positions.every((position) => position.description)) break;
    const translated = new Map(personioPositions(await read(`${host}/xml?language=${language}`)).map((position) => [position.id, position]));
    for (const position of positions) if (!position.description) position.description = translated.get(position.id)?.description ?? '';
  }
  return { postings: positions.map((position) => make(position.id, {
    url: `${host}/job/${encodeURIComponent(position.id)}`, title: position.name, location: places(position.offices), remote: position.offices.some((office) => /\bremote\b/i.test(office)),
    description: position.description, postedAt: position.createdAt,
  })) };
}

/** Descriptions per company: at least 40, more only while titles still fit the search. */
const smartDetails = 40, smartFitting = 80, smartPages = 15;
async function smartrecruiters({ read, slug, make, keywords, fit }: Context): Promise<Found> {
  const page = async (offset: number, country = '&country=de', limit = 100) => {
    const body = row(parseJson(await read(`https://api.smartrecruiters.com/v1/companies/${slug}/postings?limit=${limit}&offset=${offset}${country}`)));
    return { jobs: rows(body.content), total: Number(body.totalFound) || 0 };
  };
  const first = await page(0);
  // An unknown company also answers with an empty list, so a wrong address can only be noticed this way.
  if (!first.total) {
    if (!(await page(0, '', 1)).total) throw new SourceError('No open jobs were found at this address.');
    return { postings: [], open: 0 };
  }
  const rest = await Promise.all(Array.from({ length: Math.min(smartPages, Math.ceil(first.total / 100)) - 1 }, (_, index) => page((index + 1) * 100)));
  const oldest = Date.now() - boardAgeDays * 86_400_000, words = searchWords(keywords);
  const place = (location: Row) => {
    const country = str(location.country).toLowerCase() === 'de' ? 'Germany' : str(location.country).toUpperCase();
    return str(location.fullLocation).split(',').map((part) => part.trim()).filter(Boolean).join(', ') || [str(location.city), str(location.region), country].filter(Boolean).join(', ');
  };
  // Every description costs one request, so only the postings closest to the user's search get one.
  const chosen = [first, ...rest].flatMap((part) => part.jobs).flatMap((job) => {
    const id = str(job.id), location = row(job.location), draft = { url: `https://jobs.smartrecruiters.com/${slug}/${id}`, title: job.name, location: place(location), remote: location.remote === true, description: '', postedAt: job.releasedDate };
    const known = /^[\w-]{1,80}$/.test(id) ? make(id, draft) : undefined;
    return !known || known.postedAt && Date.parse(known.postedAt) < oldest ? [] : [{ id, draft, fit: fit?.(known) ?? 0, hits: titleFit(known.title, words), date: known.postedAt ?? '' }];
  }).sort((a, b) => b.fit - a.fit || b.hits - a.hits || b.date.localeCompare(a.date)).filter((entry, index) => index < (entry.fit ? smartFitting : smartDetails));
  const results = await Promise.allSettled(chosen.map(async ({ id, draft }) => {
    const detail = row(parseJson(await read(`https://api.smartrecruiters.com/v1/companies/${slug}/postings/${id}`)));
    const sections = row(row(detail.jobAd).sections);
    return make(id, {
      ...draft, url: str(detail.postingUrl) || draft.url,
      description: ['companyDescription', 'jobDescription', 'qualifications', 'additionalInformation'].map((name) => row(sections[name])).map((section) => { const text = htmlToText(str(section.text)); return text && [str(section.title), text].filter(Boolean).join('\n'); }).filter(Boolean).join('\n\n'),
    });
  }));
  const failure = results.find((result) => result.status === 'rejected');
  if (failure && results.every((result) => result.status === 'rejected')) throw failure.reason;
  return { postings: results.map((result) => result.status === 'fulfilled' ? result.value : undefined), open: first.total };
}

async function recruitee({ read, slug, make }: Context): Promise<Found> {
  const offers = rows(row(parseJson(await read(`https://${slug}.recruitee.com/api/offers/`))).offers).filter((offer) => !offer.status || offer.status === 'published');
  return { postings: offers.map((offer) => make(offer.id, {
    url: str(offer.careers_url), title: offer.title, remote: offer.remote === true,
    location: places([offer.location, ...list(offer.locations).map((place) => [...new Set([str(place.city) || str(place.name), str(place.state), str(place.country)])].filter(Boolean).join(', '))]),
    description: [offer.description, offer.requirements].map((part) => htmlToText(str(part))).filter(Boolean).join('\n\n'), postedAt: offer.published_at ?? offer.created_at,
  })) };
}

const fillers = new Set(['and', 'und', 'for', 'für', 'the', 'der', 'die', 'das', 'mit', 'with', 'als', 'oder', 'all', 'of', 'in', 'im', 'to', 'or',
  'werkstudent', 'working', 'student', 'praktikum', 'intern', 'internship']);
const tokens = (text: string) => text.toLowerCase().match(/[\p{L}\d+#]{2,}/gu) ?? [];
const searchWords = (keywords: string[]) => new Set(keywords.flatMap(tokens).filter((word) => !fillers.has(word)));
function titleFit(title: string, words: Set<string>) {
  const own = new Set(tokens(title));
  // Longer words also count inside German compounds ("Datenanalyst").
  return [...words].filter((word) => own.has(word) || word.length >= 5 && [...own].some((token) => token.includes(word))).length;
}

const readers: Record<BoardProvider, (context: Context) => Promise<Found>> = { greenhouse, lever, ashby, personio, smartrecruiters, recruitee };

/** Like fetchBoard, with a shared reader and the full number of open jobs. */
export async function readBoard(board: Board, company: { id?: string; name: string }, read: Reader, keywords: string[] = [], fit?: Fit): Promise<{ postings: Posting[]; open: number }> {
  if (!Object.hasOwn(readers, board.provider) || !slugPattern.test(board.slug)) throw new SourceError('This career page address is not valid.');
  const make: Context['make'] = (id, input) => posting({ ...input, source: board.provider, sourceId: str(id) && `${board.slug}:${str(id)}`, company: company.name, ...(company.id ? { companyId: company.id } : {}) });
  const found = await readers[board.provider]({ read, slug: board.slug, make, keywords, fit });
  const postings = found.postings.filter((entry) => entry !== undefined);
  return { postings, open: found.open ?? postings.length };
}

export async function fetchBoard(board: Board, company: { id?: string; name: string }, options: { signal: AbortSignal; fetch?: typeof fetch }): Promise<Posting[]> {
  return (await readBoard(board, company, createReader(options))).postings;
}
