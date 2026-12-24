import { list, parseJson, places, posting, row, rows, SourceError, str } from '../boards.ts';
import { boardAgeDays, inGermany, knownTown } from '../filter.ts';
import { htmlToText } from '../text.ts';
import type { Posting } from '../types.ts';
import { anyDate, lastMoment } from './dates.ts';
import { openPages, type Page } from './opened.ts';
import type { Feed, FeedContext, FeedReader } from './types.ts';

type Row = Record<string, unknown>;
/** Job pages opened per feed and run; the rest continues at the next run, because opened pages are remembered. */
export const pagesPerRun = 25;
const searches = 4, resultPages = 3, perPage = 10, pageBytes = 5_000_000;
const xml = 'application/xml, text/xml;q=0.9, */*;q=0.5', html = 'text/html, */*;q=0.5', json = 'application/json, */*;q=0.5';
const unreadable = () => new SourceError('The site sent an answer that Karva cannot read.');

const inside = (text: string, tag: string) => {
  const start = text.indexOf(`<${tag}>`), from = start + tag.length + 2, end = start < 0 ? -1 : text.indexOf(`</${tag}>`, from);
  return end < 0 ? '' : text.slice(from, end).trim().replace(/^<!\[CDATA\[/, '').replace(/\]\]>$/, '').trim();
};
const line = (text: string) => htmlToText(text).replace(/\s+/g, ' ');
const attribute = (text: string, name: string) => line(text.split(`${name}="`)[1]?.split('"')[0] ?? '');
const readable = (text: string) => { try { return decodeURIComponent(text); } catch { return text; } };
const countryName = (value: unknown) => { const name = str(value) || str(row(value).name); return /^(?:de|deu|ger|deutschland|germany)$/i.test(name) ? 'Germany' : name.length === 2 ? name.toUpperCase() : name; };
const tooOld = (date: string | undefined, now: Date) => !!date && Date.parse(date) < now.getTime() - boardAgeDays * 86_400_000;

/** What was found counts, even when the site refused a page; without anything the reading failed. */
async function opened(feed: Feed, context: FeedContext, pages: Page[]): Promise<Posting[]> {
  const { found, problem } = await openPages(feed, context, pages, pagesPerRun);
  if (problem && !found.size) throw problem;
  return [...found.values()];
}

/** Runs one search after another and keeps what each one found before a problem; the feed only fails when none of them worked. */
async function each(queries: string[], { signal }: FeedContext, run: (query: string, add: (jobs: Row[]) => void) => Promise<void>): Promise<Row[]> {
  const found: Row[] = [];
  let worked = !queries.length, problem: unknown;
  for (const query of queries) {
    try { await run(query, (jobs) => { found.push(...jobs); worked = true; }); } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof SourceError)) throw error;
      problem = error;
    }
  }
  if (!worked) throw problem;
  return found;
}
/** Newest first; without a date the higher job number in the address counts as newer. */
const newest = <T extends { date?: string; number?: number }>(jobs: T[]) => jobs.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || (b.number ?? 0) - (a.number ?? 0));

// ---- Pages with JobPosting data ----------------------------------------------------------------------------------

function looseJson(text: string): unknown {
  try { return JSON.parse(text); } catch { /* Some sites leave line breaks inside texts or a comma at the end. */ }
  try { return JSON.parse(text.replace(/[\u0000-\u001f]+/g, ' ').replace(/^\s*(?:\/\/\s*)?<!\[CDATA\[|(?:\/\/\s*)?\]\]>\s*$/g, '').replace(/,\s*(?=[}\]])/g, '')); } catch { return; }
}

/** Every object of the JSON-LD blocks in a page: single objects, lists and "@graph". Only parsed, never run. */
function jsonLd(page: string): Row[] {
  const nodes: Row[] = [];
  const visit = (value: unknown, depth: number) => {
    if (depth > 5 || nodes.length >= 1000 || !value || typeof value !== 'object') return;
    if (Array.isArray(value)) { for (const entry of value) visit(entry, depth + 1); return; }
    nodes.push(value as Row);
    visit((value as Row)['@graph'], depth + 1); visit((value as Row).mainEntity, depth + 1);
  };
  // A text inside the data may itself contain "<script", so each block ends only at its closing tag.
  const opening = /<script\b/gi, closing = /<\/script/gi;
  for (let tag = opening.exec(page); tag; tag = opening.exec(page)) {
    const start = page.indexOf('>', tag.index);
    closing.lastIndex = start;
    const end = start < 0 ? undefined : closing.exec(page)?.index;
    if (end === undefined) break;
    if (/application\/ld\+json/i.test(page.slice(tag.index, start))) visit(looseJson(page.slice(start + 1, end)), 0);
    opening.lastIndex = end;
  }
  return nodes;
}
const isType = (node: Row, name: string) => [node['@type']].flat().some((type) => str(type).replace(/^.*[/:#]/, '') === name);

/** The job advert of one page with its deadline. {}: the advert has no title or text. undefined: a page without any advert, like a maintenance page. */
export function readJobPage(feed: Feed, url: string, page: string, known: { location?: string; postedAt?: string } = {}): { posting?: Posting } | undefined {
  const nodes = jsonLd(page), adverts = nodes.filter((node) => isType(node, 'JobPosting')), job = adverts.find((node) => str(node.title ?? node.name) && str(node.description));
  if (!job) return adverts.length ? {} : undefined;
  const ids = new Map(nodes.filter((node) => str(node['@id']) && Object.keys(node).length > 1).map((node) => [str(node['@id']), node]));
  const whole = (value: unknown) => typeof value === 'string' ? { name: value } : (Object.keys(row(value)).length === 1 && ids.get(str(row(value)['@id']))) || row(value);
  const { country = '', town: marker = '' } = feed.options ?? {}, closesAt = lastMoment(job.validThrough), at = marker ? page.indexOf(marker) : -1;
  const shown = at < 0 ? '' : line(page.slice(at + marker.length, at + marker.length + 100).split(/["<✓|]/)[0]!).trim();
  const remote = [job.jobLocationType].flat().some((type) => /telecommute/i.test(str(type)));
  const found = [job.jobLocation].flat().slice(0, 50).flatMap((value) => {
    const place = whole(value), address: Row = typeof place.address === 'string' ? { addressLocality: place.address } : row(place.address);
    const land = countryName([address.addressCountry].flat()[0]) || country, region = line(str(address.addressRegion));
    const towns = [address.addressLocality].flat().slice(0, 50).map((town) => line(str(town))).filter((town) => /\p{L}/u.test(town));
    // A postcode alone would look like the name of a town.
    return (towns.length ? towns : [str(address.postalCode) ? shown : line(str(place.name))]).map((town) => [town, region.length > 3 && !town.includes(region) ? region : '', town.includes(land) ? '' : land].filter(Boolean).join(', '));
  });
  const allowed = [job.applicantLocationRequirements].flat().slice(0, 50).map((value) => countryName(whole(value)));
  return { posting: posting({
    source: feed.id, sourceId: readable(new URL(url).pathname).slice(1, 200), url, title: job.title ?? job.name, company: feed.options?.company !== 'site' && str(whole(job.hiringOrganization).name) || feed.name,
    location: known.location || places(found.filter((name) => name !== country)) || places(allowed) || [feed.options?.location ?? '', country].filter(Boolean).join(', '), remote, description: htmlToText(str(job.description)), postedAt: anyDate(job.datePosted) ?? known.postedAt, ...(closesAt ? { closesAt } : {}),
  }) };
}

function sitemapEntries(body: string) {
  if (!/<urlset\b/.test(body)) throw unreadable();
  return body.split(/<url>/).slice(1).map((part) => ({ address: inside(part, 'loc').replace(/&amp;/g, '&'), changed: inside(part, 'lastmod') }));
}
/** The links of a plain list page, for sites without a sitemap of their jobs. */
const pageLinks = (body: string) => body.split(/\bhref="/).slice(1).map((part) => ({ address: part.slice(0, part.indexOf('"')).replace(/&amp;/g, '&'), changed: '' }));

/**
 * Any site that lists its job pages in a sitemap and describes each job as schema.org JobPosting. Options:
 * path: where the job pages start; titles 'address': the address contains the title, so other jobs are never opened;
 * lastmod 'ignore': the site changes this date every day; list 'links': an HTML list instead of a sitemap; country and location: used when the page names none;
 * company 'site': the page names only a department, so the name from the registry is used; place 'address': the address names the town in front of the title;
 * town: the words in front of the town, for pages whose data has only a postcode.
 */
export const jobposting: FeedReader = async (feed, context) => {
  const { path = '/', titles, lastmod, list: kind, place } = feed.options ?? {}, start = new URL(feed.url);
  const entries = (kind === 'links' ? pageLinks : sitemapEntries)(await context.read(feed.url, { accept: kind === 'links' ? html : xml }));
  const pages = new Map<string, { version: string; date?: string }>();
  for (const { address, changed } of entries) {
    const url = URL.parse(address, start);
    if (!url || url.origin !== start.origin || url.username || !url.pathname.startsWith(path) || url.pathname.length <= path.length || /\/apply/.test(url.pathname)) continue;
    url.hash = '';
    if (!pages.has(url.href)) pages.set(url.href, { version: lastmod === 'ignore' ? '' : changed, date: lastmod === 'ignore' ? undefined : anyDate(changed) });
  }
  if (kind === 'links' && !pages.size) throw unreadable();
  const wanted = [...pages].flatMap(([url, page]) => {
    const parts = readable(new URL(url).pathname.slice(path.length)).replace(/[-_+.]+/g, ' ').split('/'), text = parts.join(' '), fit = titles === 'address' ? Number(context.wants(text)) : 1;
    // Jobs abroad are left out later anyway, so their pages come last. For Personio only a known foreign place is abroad; without a source an unknown one is, too.
    const german = (source: string) => inGermany({ location: place ? parts[0]! : text, remote: false, source }), near = !german('personio') ? 0 : place && german('') ? 2 : 1;
    return fit > 0 ? [{ url, ...page, fit: near * 1e6 + fit }] : [];
  });
  return opened(feed, context, newest(wanted.map((page) => ({ ...page, number: Number(page.url.match(/\d{5,15}(?!.*\d{5})/)?.[0] ?? 0) }))).map(({ url, version, fit }) => ({ url, version, fit, open: async () => readJobPage(feed, url, await context.read(url, { accept: html, maxBytes: pageBytes })) })));
};

// ---- Eightfold: Infineon, Vodafone -------------------------------------------------------------------------------

/** "Regensburg, BY, DE" becomes "Regensburg, Germany". */
const shortPlace = (value: unknown) => { const parts = str(value).split(',').map((part) => part.trim()).filter(Boolean); return parts.length > 1 ? [parts[0], countryName(parts.at(-1))].join(', ') : countryName(parts[0] ?? ''); };

export const eightfold: FeedReader = async (feed, context) => {
  const start = new URL(feed.url), domain = start.searchParams.get('domain') ?? '';
  const positions = await each(context.queries.slice(0, searches), context, async (query, add) => {
    for (let page = 0; page < resultPages; page++) {
      const url = new URL(start);
      url.searchParams.set('query', query); url.searchParams.set('start', String(page * perPage));
      const data = row(row(parseJson(await context.read(url.href, { accept: json }))).data), jobs = rows(data.positions);
      add(jobs);
      if (jobs.length < perPage || (page + 1) * perPage >= Number(data.count)) break;
    }
  });
  const jobs = [...new Map(positions.map((job) => [str(job.id), job])).values()].flatMap((job) => {
    const id = str(job.id), date = anyDate(job.postedTs), location = places((Array.isArray(job.standardizedLocations) && job.standardizedLocations.length ? job.standardizedLocations : [job.locations].flat()).map(shortPlace));
    const fit = Number(context.wants(line(str(job.name))));
    return /^\d{1,30}$/.test(id) && /\bGermany\b/.test(location) && !tooOld(date, context.now) && fit > 0 ? [{ id, job, date, location, fit }] : [];
  });
  return opened(feed, context, newest(jobs).map(({ id, job, date, location, fit }) => {
    const url = `${start.origin}/api/pcsx/position_details?${new URLSearchParams({ position_id: id, domain, hl: 'de' })}`;
    return { url, version: str(job.postedTs), fit, open: async () => {
      const detail = row(row(parseJson(await context.read(url, { accept: json }))).data), link = URL.parse(str(detail.publicUrl)), description = htmlToText(str(detail.jobDescription));
      return description ? { posting: posting({
        source: feed.id, sourceId: id, url: link?.origin === start.origin ? link.href : `${start.origin}/careers/job/${id}`, title: job.name, company: feed.name,
        location, remote: /^remote/i.test(str(job.workLocationOption)), description, postedAt: date,
      }) } : Object.keys(detail).length ? {} : undefined;
    } };
  }));
};

// ---- BMW ---------------------------------------------------------------------------------------------------------

/** The inner HTML of every <div> that carries this attribute, with the <div>s inside it. */
function blocks(page: string, marker: string): string[] {
  return page.split(marker).slice(1, 20).map((part) => {
    const start = part.indexOf('>') + 1, tags = /<(\/?)div\b/gi;
    tags.lastIndex = start;
    for (let depth = 1, tag = tags.exec(part); tag; tag = tags.exec(part)) if (!(depth += tag[1] ? -1 : 1)) return part.slice(start, tag.index);
    return part.slice(start);
  });
}

export const bmw: FeedReader = async (feed, context) => {
  const start = new URL(feed.url);
  const table = await each(context.queries.slice(0, searches), context, async (query, add) => {
    for (let page = 0; page < resultPages; page++) {
      const url = new URL(start);
      url.searchParams.set('rowIndex', String(page * perPage)); url.searchParams.set('blockCount', String(perPage)); url.searchParams.set('textSearch', query);
      const body = await context.read(url.href, { accept: html });
      if (!body.includes('data-counter="')) throw unreadable();
      const jobs = body.split('data-job-id="').slice(1).map((part) => ({
        id: part.slice(0, part.indexOf('"')), title: attribute(part, 'data-job-title'), town: attribute(part, 'data-job-location'), company: attribute(part, 'data-job-legal-entity'), date: attribute(part, 'data-posting-date'),
      }));
      add(jobs);
      if (jobs.length < perPage || (page + 1) * perPage >= Number(attribute(body, 'data-counter'))) break;
    }
  });
  const jobs = [...new Map(table.map((job) => [str(job.id), job])).values()].flatMap((job) => {
    const id = str(job.id), date = anyDate(job.date), fit = Number(context.wants(str(job.title)));
    return /^\d{1,20}$/.test(id) && !tooOld(date, context.now) && fit > 0 ? [{ id, job, date, fit }] : [];
  });
  return opened(feed, context, newest(jobs).map(({ id, job, date, fit }) => {
    const url = `${start.origin}/de/de/jobfinder/job-description.${id}.html`;
    return { url, version: str(job.date), fit, open: async () => {
      const page = await context.read(url, { accept: html, maxBytes: pageBytes }), description = blocks(page, 'itemprop="description"').map(htmlToText).filter(Boolean).join('\n\n');
      // The list has only the town; the page names the country.
      const [town = '', country = ''] = ['addressLocality', 'addressRegion'].map((name) => line(blocks(page, `itemprop="${name}"`)[0] ?? ''));
      return description ? { posting: posting({
        source: feed.id, sourceId: id, url, title: job.title, company: str(job.company) || feed.name, location: [town || str(job.town), countryName(country)].filter(Boolean).join(', '), remote: false, description, postedAt: date,
      }) } : undefined;
    } };
  }));
};

// ---- Phenom: Allianz, EnBW ---------------------------------------------------------------------------------------

/** The JSON object after a key inside a script, found by counting brackets. The script itself is never run. */
function objectAfter(page: string, key: string): Row {
  const at = page.indexOf(key), start = at < 0 ? -1 : page.indexOf('{', at);
  if (start < 0) throw unreadable();
  for (let index = start, depth = 0, quoted = false; index < page.length; index++) {
    const char = page.charCodeAt(index);
    if (quoted) { if (char === 92) index++; else if (char === 34) quoted = false; }
    else if (char === 34) quoted = true;
    else if (char === 123) depth++;
    else if (char === 125 && !--depth) return row(parseJson(page.slice(start, index + 1)));
  }
  throw unreadable();
}
const values = (value: unknown): string => Array.isArray(value) ? value.map(values).join(' ') : value && typeof value === 'object' ? Object.values(value).map(values).join(' ') : str(value);
/** Single words, because these sites find nothing for some word pairs. */
const searchWords = (queries: string[]) => [...new Map(queries.flatMap((query) => query.match(/[\p{L}\d]{4,}/gu) ?? []).filter((word) => !/^(?:working|with|and|und|mit|für)$/i.test(word)).map((word) => [word.toLowerCase(), word])).values()].slice(0, searches);

/** Options: most: more results than this mean that the search word was ignored; id: the field used in job addresses. */
export const phenom: FeedReader = async (feed, context) => {
  const start = new URL(feed.url), most = Number(feed.options?.most ?? 300), idField = feed.options?.id ?? 'jobSeqNo';
  const answers = await each(searchWords(context.queries), context, async (word, add) => {
    let total: number | undefined;
    for (let page = 0; page < 2; page++) {
      const url = new URL(start);
      url.searchParams.set('keywords', word);
      if (page) url.searchParams.set('from', String(page * perPage));
      const answer = objectAfter(await context.read(url.href, { accept: html }), '"eagerLoadRefineSearch":'), hits = Number(answer.totalHits), jobs = list(row(answer.data).jobs);
      if (!Number.isFinite(hits)) throw unreadable();
      // An ignored search word brings every job in the world: too many hits, and most do not contain the word.
      const stem = word.toLowerCase().slice(0, 7), matching = jobs.filter((job) => values(job).toLowerCase().includes(stem)).length;
      if (hits > most || matching * 2 < jobs.length || total !== undefined && hits !== total) { if (page) break; throw new SourceError('The site ignored the search words, so Karva left its answer out.'); }
      total = hits;
      add(jobs);
      if (jobs.length < perPage || (page + 1) * perPage >= total) break;
    }
  });
  const jobs = [...new Map(answers.map((job) => [str(job[idField]), job])).values()].flatMap((job) => {
    const id = str(job[idField]), date = anyDate(job.postedDate), title = line(str(job.title)), country = countryName(job.country), fit = Number(context.wants(title));
    return /^\w{1,80}$/.test(id) && title && country === 'Germany' && !tooOld(date, context.now) && fit > 0 ? [{ id, title, date, fit, location: [line(str(job.city)), country].filter(Boolean).join(', ') }] : [];
  });
  return opened(feed, context, newest(jobs).map(({ id, title, date, location, fit }) => {
    const url = new URL(`job/${id}/${encodeURIComponent(title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, ''))}`, start).href;
    return { url, version: date ?? '', fit, open: async () => readJobPage(feed, url, await context.read(url, { accept: html, maxBytes: pageBytes }), { location, postedAt: date }) };
  }));
};

// ---- GermanTechJobs ----------------------------------------------------------------------------------------------

/** Towns seen in this feed that the filter does not know. */
const smallTowns = new Set(`Ahrensburg|Amerang|Bad Ems|Bad Friedrichshall|Bad Mergentheim|Bendorf|Blaustein|Blumberg|Bönningstedt|Boppard|Espelkamp|Esslingen am Neckar|Fürstenfeldbruck|Germering|Gifhorn|Greven|Groß Lindow|Hameln|Hauzenberg|Holzgerlingen|Ihlow Riepe|Immenstaad
Inzell|Ladbergen|Magstadt|Neckarsulm|Neustadt|Neuwied|Oberhaching|Olching|Ötigheim|Pulheim|Ruhla-Thal|Sauerlach|Schönaich|Senden|Siegsdorf|Stahnsdorf|Vellmar|Waldbronn|Warendorf|Windhagen|Wutha-Farnroda`.split(/[|\n]/));
/** The feed has no field for the place, but many titles end with it: "Data Engineer - Kiel". Only known names count; any other ending belongs to the title. */
function titlePlace(text: string) {
  const at = text.lastIndexOf(' - '), towns = at < 1 ? [] : text.slice(at + 3).split(/\s(?:und|and|oder|or)\s|[,/]/).map((town) => town.trim());
  if (!towns.length || !towns.every((town) => smallTowns.has(town) || knownTown(town))) return { title: text, location: 'Germany' };
  return { title: text.slice(0, at).trim(), location: places(towns.map((town) => smallTowns.has(town) || inGermany({ location: town, remote: false, source: '' }) ? `${town}, Germany` : town)) };
}

export const germantechjobs: FeedReader = async (feed, context) => {
  const body = await context.read(feed.url, { accept: xml, maxBytes: 40_000_000 });
  if (!/<rss\b/.test(body)) throw unreadable();
  const found = new Map<string, Posting>();
  for (const item of body.split('<item>').slice(1)) {
    // "Title @ Company [60.000 - 100.000 €]". The site estimates these salaries, so they are left out here and in the text.
    const heading = line(inside(item, 'title')).replace(/\s*\[[^[\]]*\]$/, ''), at = heading.lastIndexOf(' @ '), url = URL.parse(inside(item, 'link').replace(/&amp;/g, '&'));
    const postedAt = anyDate(inside(item, 'pubDate'));
    if (at < 1 || url?.origin !== new URL(feed.url).origin || tooOld(postedAt, context.now) || !context.wants(heading.slice(0, at))) continue;
    url.search = '';
    const job = posting({
      source: feed.id, sourceId: readable(url.pathname).replace(/^\/jobs\//, '').slice(0, 200), url: url.href, ...titlePlace(heading.slice(0, at)), company: heading.slice(at + 3), remote: false,
      description: htmlToText(inside(item, 'content:encoded') || inside(item, 'description')).replace(/^Salary:.*\n*/i, ''), postedAt,
    });
    if (job) found.set(job.sourceId, job);
  }
  return [...found.values()];
};
