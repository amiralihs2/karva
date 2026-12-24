import { list, parseJson, places, posting, row, rows, SourceError, str } from '../boards.ts';
import { inGermany } from '../filter.ts';
import { htmlToText } from '../text.ts';
import type { Posting } from '../types.ts';
import { anyDate } from './dates.ts';
import { type Feed, type FeedContext, type FeedReader, FeedRefused } from './types.ts';

type Row = Record<string, unknown>;
const maxItems = 5000;
const unreadable = () => new SourceError('The site sent an answer that Karva cannot read.');
const usable = (postings: (Posting | undefined)[]) => [...new Map(postings.filter((entry) => entry !== undefined).map((entry) => [entry.sourceId, entry])).values()];

/** CDATA is escaped first, so markup inside a job text can never look like feed structure. Entities a document defines itself are never expanded. */
const flat = (xml: string) => xml.replace(/<!\[CDATA\[([\s\S]*?)(?:\]\]>|$)/g, (_, text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
/** The contents of every element with this name, in one pass over the text. */
function elements(xml: string, name: string, limit = maxItems) {
  const found: string[] = [], start = new RegExp(`<${name}(?:\\s[^<>]*)?/?>`, 'g'), close = `</${name}>`;
  for (let match = start.exec(xml); match && found.length < limit; match = start.exec(xml)) {
    if (match[0].endsWith('/>')) { found.push(''); continue; }
    const end = xml.indexOf(close, start.lastIndex);
    if (end < 0) break;
    found.push(xml.slice(start.lastIndex, end).trim());
    start.lastIndex = end + close.length;
  }
  return found;
}
const element = (xml: string, name: string) => elements(xml, name, 1)[0] ?? '';
const line = (text: string) => htmlToText(text.slice(0, 5000)).replace(/\s+/g, ' ').trim();

const regions = new Intl.DisplayNames('en', { type: 'region' });
/** "DE" becomes "Germany"; anything that is not a two-letter code stays as it is. */
const country = (name: string) => /^[A-Z]{2}$/.test(name) ? regions.of(name) ?? name : name;
/** Uses the registry's place and country only where the site gives none. DLR writes towns only, and one of them is its site in Spain. */
function place(feed: Feed, town: string, land = '') {
  const name = town || (land ? '' : feed.options?.location ?? ''), region = country(land) || (/^almer[ií]a$/i.test(name) ? 'Spain' : feed.options?.country ?? '');
  return region && !name.toLowerCase().includes(region.toLowerCase()) ? [name, region].filter(Boolean).join(', ') : name;
}

type Pages = { limit: number; path: RegExp; /** The feed's short text may also show that a job fits. */ short?: boolean; skip?(posting: Posting): boolean; version(posting: Posting): string; read(html: string, posting: Posting): Posting | null; merge(posting: Posting, page: Posting): Posting };
/** Opens job pages not opened before, at most `limit` per run and only for jobs the user may want. A refusal ends the whole reading. */
async function withPages(feed: Feed, context: FeedContext, postings: Posting[], pages: Pages) {
  let left = pages.limit, failures = 0;
  const found: Posting[] = [], home = URL.parse(feed.url)?.host;
  for (const entry of postings) {
    const url = URL.parse(entry.url), version = pages.version(entry);
    let page = context.cache.get(entry.url, version);
    if (page === undefined && left > 0 && !pages.skip?.(entry) && url?.protocol === 'https:' && url.host === home && pages.path.test(url.pathname) && (context.wants(entry.title) || pages.short && context.wants(entry.description.slice(0, 400)))) {
      left--;
      try {
        page = pages.read(await context.read(entry.url, { accept: 'text/html', maxBytes: 3_000_000 }), entry);
        failures = 0;
      } catch (error) {
        context.signal.throwIfAborted();
        if (error instanceof FeedRefused) throw error;
        // A page that is gone is not asked for again; any other failure gets a new chance at the next reading.
        if (error instanceof SourceError && (error.status === 404 || error.status === 410)) page = null; else if (++failures >= 3) left = 0;
      }
      if (page !== undefined) context.cache.set(entry.url, version, page);
    }
    found.push(page ? pages.merge(entry, page) : entry);
  }
  return found;
}

// All these career sites run on the same servers, which refuse bursts, so they are read one after another.
let turn: Promise<unknown> = Promise.resolve();

/** SAP SuccessFactors career sites: one RSS file with every job and its text. Its expiry date only says when the file ends, so it is ignored. */
export const successfactors: FeedReader = (feed, context) => {
  const mine = turn.then(async () => {
    context.signal.throwIfAborted();
    const xml = flat(await context.read(feed.url));
    if (!/<rss\b/.test(xml)) throw unreadable();
    const postings = usable(elements(xml, 'item').map((item) => {
      const where = line(element(item, 'g:location')), title = line(element(item, 'title')), suffix = ` (${where})`;
      const parts = where.split(',').map((part) => part.trim()).filter((part) => part && !/\d/.test(part)), last = parts.at(-1) ?? '';
      const land = /^[A-Z]{2}$/.test(last) ? parts.pop()! : '';
      return posting({
        source: feed.id, sourceId: line(element(item, 'g:id')) || line(element(item, 'guid')), url: line(element(item, 'link')), title: where && title.endsWith(suffix) ? title.slice(0, -suffix.length) : title,
        company: line(element(item, 'g:employer')) || feed.name, location: place(feed, parts.join(', '), land), remote: /\bremote\b/i.test(where), description: htmlToText(element(item, 'description')),
      });
    })).sort((a, b) => Number(b.sourceId) - Number(a.sourceId) || 0);
    // The date is only on the job page. Higher numbers are newer jobs, so those come first; the rest follow at later readings.
    return withPages(feed, context, postings, {
      limit: 8, skip: (entry) => !inGermany(entry), path: /^\/(?:[\w-]{1,60}\/)?job\//, version: () => '1', merge: (entry, page) => ({ ...entry, ...(page.postedAt ? { postedAt: page.postedAt } : {}) }),
      read(html, entry) {
        const at = html.indexOf('itemprop="datePosted"'), tag = at < 0 ? '' : html.slice(Math.max(html.lastIndexOf('<', at), at - 300), at + 300).split('>')[0]!, date = anyDate(tag.match(/content="([^"]{1,60})"/)?.[1]);
        return date ? { ...entry, description: '', postedAt: date } : null;
      },
    });
  });
  turn = mine.catch(() => {});
  return mine;
};

const headings: Record<string, [string, string, string]> = { de: ['Aufgaben', 'Profil', 'Angebot'], en: ['Tasks', 'Profile', 'Offer'] };
/** d.vinci's public job list. */
export const dvinci: FeedReader = async (feed, context) => {
  const jobs = rows(parseJson(await context.read(feed.url))).slice(0, maxItems), openings = new Map<string, Row[]>();
  for (const job of jobs) {
    const id = str(row(job.jobOpening).id) || `job ${str(job.id)}`, same = openings.get(id);
    if (same) same.push(job); else openings.set(id, [job]);
  }
  // One opening is often published in German and in English: keep one language, but every job in it.
  const chosen = [...openings.values()].flatMap((all) => {
    const languages = [...new Set(all.map((job) => str(job.language)))].map((language) => all.filter((job) => str(job.language) === language));
    return languages.sort(([a, ...first], [b, ...second]) => second.length - first.length || Number(b!.language === 'en') - Number(a!.language === 'en'))[0]!;
  });
  return usable(chosen.map((job) => {
    const opening = row(job.jobOpening), end = anyDate(job.endDate);
    if (end && Date.parse(end) < context.now.getTime()) return;
    const title = str(job.position), subtitle = str(job.subtitle), names = headings[str(job.language)] ?? headings.en!;
    const towns = list(opening.locations).slice(0, 50).map((entry) => {
      const address = row(entry.address), town = str(address.city), name = str(entry.name), land = row(entry.country).isoA2 ?? row(address.country).isoA2;
      if (/^(?:nationwide|bundesweit|deutschlandweit)$/i.test(name)) return 'Germany';
      // "Karlsruhe (and Eggenstein-Leopoldshafen)" says more than the town of the address.
      return place(feed, /^(?:other|sonstige[rs]?|andere[rs]?)$/i.test(name) ? town : name.includes(town) ? name : town, str(land));
    });
    const unit = line(str(row(opening.company).name)), group = feed.group === 'company', dates = [job.startDate, opening.createdDate].map(anyDate);
    const part = (text: unknown, heading = '') => { const body = htmlToText(str(text)); return body && [heading, body].filter(Boolean).join('\n'); };
    return posting({
      source: feed.id, sourceId: str(job.id), url: str(job.jobPublicationURL), title: !subtitle ? title : `${title}${/^[-–(\p{Ll}]/u.test(subtitle) ? ' ' : ' – '}${subtitle}`,
      // A company group names the subsidiary here; research centres and hospitals name the institute.
      company: group && unit || feed.name, location: places(towns) || place(feed, line(str(opening.location))), remote: false, postedAt: dates.find((date) => date && Date.parse(date) <= context.now.getTime()),
      description: [group ? '' : unit, part(job.introduction), part(job.tasks, names[0]), part(job.profile, names[1]), part(job.weOffer, names[2]), part(job.closingText)].filter(Boolean).join('\n\n'),
    });
  }));
};

/** Teamtailor's documented RSS: `per_page` and `offset` lead through longer lists. */
export const teamtailor: FeedReader = async (feed, context) => {
  const items: string[] = [], seen = new Set<string>();
  for (let page = 0; page < 5; page++) {
    const url = new URL(feed.url);
    url.searchParams.set('per_page', '200');
    if (items.length) url.searchParams.set('offset', String(items.length));
    const xml = flat(await context.read(url.href));
    if (!/<rss\b/.test(xml)) throw unreadable();
    const fresh = elements(xml, 'item').filter((item) => { const id = element(item, 'guid') || element(item, 'link'); return !seen.has(id) && seen.add(id); });
    items.push(...fresh);
    if (fresh.length < 100) break;
  }
  return usable(items.slice(0, maxItems).map((item) => posting({
    source: feed.id, sourceId: line(element(item, 'guid')) || line(element(item, 'link')), url: line(element(item, 'link')), title: line(element(item, 'title')), company: feed.name,
    location: places(elements(item, 'tt:location', 50).map((entry) => place(feed, line(element(entry, 'tt:city')), line(element(entry, 'tt:country'))))) || place(feed, ''),
    remote: element(item, 'remoteStatus') === 'fully', description: htmlToText(element(item, 'description')), postedAt: anyDate(line(element(item, 'pubDate'))),
  })));
};

/** The first schema.org JobPosting of a job page. Some sites put raw line breaks inside its texts. */
function jobData(html: string): Row | undefined {
  for (let at = html.indexOf('<script'), count = 0; at >= 0 && count < 100; at = html.indexOf('<script', at + 7), count++) {
    const open = html.indexOf('>', at), end = html.indexOf('</script', at);
    if (open < 0 || end < open) return;
    if (!html.slice(at, Math.min(open, at + 500)).includes('ld+json')) continue;
    try {
      const data: unknown = JSON.parse(html.slice(open + 1, end).replace(/[\x00-\x1f]+/g, ' '));
      const found = [data, ...list(data), ...list(row(data)['@graph'])].map(row).find((entry) => [entry['@type']].flat().includes('JobPosting'));
      if (found) return found;
    } catch { /* The next block may be readable. */ }
  }
}
function jobPage(feed: Feed, html: string, entry: Posting): Posting | null {
  const job = jobData(html), text = job && htmlToText(str(job.description));
  if (!job || !text) return null;
  const spots = [job.jobLocation].flat().slice(0, 50).map((spot) => row(row(spot).address)).map((address) => {
    const land = str(address.addressCountry) || str(row(address.addressCountry).name), town = str(address.addressLocality);
    return town || land ? place(feed, town, land) : '';
  });
  return { ...entry, company: line(str(row(job.hiringOrganization).name)).slice(0, 200) || entry.company, location: places(spots).slice(0, 600) || entry.location, description: text.slice(0, 12_000).trim() };
}

const latin = new TextDecoder('windows-1252');
/** DFKI's own job list. It also holds names and addresses of recruiters, which are never read. */
function dfki(feed: Feed, body: string, now: Date) {
  return rows(row(parseJson(body)).jobs).slice(0, maxItems).map((job) => {
    const internet = row(row(job.publication).internet), end = anyDate(internet.closing_date), file = URL.parse(str(job.weblink))?.pathname.split('/').at(-1) ?? '';
    if (job.status !== 'open' || job.display_in_list === 'N' || end && Date.parse(end) + 86_400_000 < now.getTime() || !/^[\w-]{1,200}\.html$/.test(file)) return;
    const extra = Object.values(row(job.classifications)).map(row), values = (name: string) => list(extra.find((entry) => str(entry.name) === name)?.values).map((value) => str(value.class_val)).filter(Boolean);
    const title = (values('Stellenausschreibung Titel lang - DE')[0] ?? str(job.title)).replace(/[\x80-\x9f]/g, (sign) => latin.decode(Uint8Array.of(sign.charCodeAt(0))));
    return posting({
      // The listed address only redirects; this is where it leads.
      source: feed.id, sourceId: str(job.id), url: `${new URL(feed.url).origin}/ausschreibung/${file}`, title, company: feed.name, location: places(values('Standort').map((town) => place(feed, town))) || place(feed, ''),
      remote: false, description: values('Bereich').join(', '), postedAt: anyDate(internet.publish_date),
    });
  });
}

/** Sites whose feed has only a short text, and whose robots.txt allows these job pages. */
const jobPages: Record<string, RegExp> = { 'www.mpg.de': /^\/(?:\d+\/|job-)[\w-]+$/, 'www.jobs.tu-berlin.de': /^\/stellenausschreibungen\/\d+$/, 'jobs.dfki.de': /^\/ausschreibung\/[\w-]+\.html$/ };
/** RSS, Atom and DFKI's JSON list. */
export const syndication: FeedReader = async (feed, context) => {
  const body = await context.read(feed.url), versions = new Map<string, string>();
  let found: (Posting | undefined)[];
  if (/^\s*\{/.test(body)) found = dfki(feed, body, context.now);
  else {
    const xml = flat(body), atom = /<feed\b/.test(xml);
    if (!atom && !/<rss\b/.test(xml)) throw unreadable();
    found = elements(xml, atom ? 'entry' : 'item').map((item) => {
      const links = item.match(/<link\s[^<>]*>/g) ?? [], href = (links.find((link) => /rel="alternate"/.test(link)) ?? links[0])?.match(/href="([^"]*)"/)?.[1];
      const link = line(atom ? href ?? '' : element(item, 'link')), guid = line(element(item, atom ? 'id' : 'guid'));
      // TU Berlin calls most jobs "Studentische Beschäftigung"; only the unit tells them apart.
      const unit = atom ? line(element(element(item, 'author'), 'name')) : '', title = line(element(item, 'title')), changed = anyDate(line(element(item, 'updated')));
      const entry = posting({
        source: feed.id, sourceId: (/^https?:/.test(guid) || !guid ? link.split(/[?#]/)[0]! : guid).slice(0, 300), url: link, title: [title, unit.replace(/^[^,]*,\s*/, '')].filter(Boolean).join(' – '), company: feed.name, location: place(feed, ''), remote: false,
        description: [unit, htmlToText(element(item, atom ? 'summary' : 'description') || element(item, atom ? 'content' : 'content:encoded'))].filter(Boolean).join('\n\n'),
        postedAt: anyDate(line(element(item, atom ? 'published' : 'pubDate'))) ?? anyDate(line(element(item, 'dc:date'))) ?? changed,
      });
      if (entry && changed) versions.set(entry.sourceId, changed);
      return entry;
    });
  }
  const postings = usable(found).sort((a, b) => (b.postedAt ?? '').localeCompare(a.postedAt ?? '')), path = jobPages[URL.parse(feed.url)?.host ?? ''];
  return !path ? postings : withPages(feed, context, postings, {
    limit: 20, path, short: true, version: (entry) => versions.get(entry.sourceId) ?? entry.postedAt ?? '1', read: (html, entry) => jobPage(feed, html, entry),
    merge: (entry, page) => ({ ...entry, company: page.company, location: page.location, description: page.description }),
  });
};
