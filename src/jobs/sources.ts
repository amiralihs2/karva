import type { SearchTrack } from '../domain.ts';
import type { Company, JobSettings, Posting, SourceReport } from './types.ts';
import { createReader, list, parseJson, posting, readBoard, type Reader, row, rows, SourceError, str } from './boards.ts';
import { relevance, wantedTown } from './filter.ts';
import { htmlToText } from './text.ts';

type Keys = { appId: string; appKey: string };
const present = (postings: (Posting | undefined)[]) => postings.filter((entry) => entry !== undefined);
const unique = (postings: Posting[]) => [...new Map(postings.map((entry) => [entry.sourceId, entry])).values()];
const safeMessage = (error: unknown) => error instanceof SourceError ? error.message : 'The site sent an answer that Karva cannot read.';

/** Search texts for sources that need one: every track's title first, then the kind of job, then keywords. `main` counts the texts before the keywords. */
function queries(tracks: SearchTrack[], limit: number, german: boolean) {
  const kinds = new Set(tracks.flatMap((track) => track.employmentTypes));
  const main = [
    ...tracks.map((track) => track.title),
    ...(kinds.has('Working student') ? [german ? 'Werkstudent Data' : 'working student'] : []), ...(kinds.has('Internship') ? [german ? 'Praktikum Data' : 'internship'] : []),
    ...(german ? tracks.map((track) => track.titleDe ?? '') : []),
  ];
  const distinct = (all: string[]) => [...new Map(all.map((text) => text.replace(/\([^()]*\)/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean).map((text) => [text.toLowerCase(), text])).values()].slice(0, limit);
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
 * At most eight requests, because the free daily quota is small. When every track names only towns, each request asks for one of them:
 * first until every text and every town had a turn, then the titles in further towns, then the rest. More than eight towns do not fit, so then all of Germany is asked.
 */
function adzunaSearches(tracks: SearchTrack[]) {
  const limit = 8, { titles, main, all } = queries(tracks, limit, true), found = tracks.flatMap((track) => track.locations).map(wantedTown), towns = [...new Set(found.filter((town) => town !== undefined))];
  if (!towns.length || towns.length > limit || found.includes(undefined) || tracks.some((track) => !track.locations.length)) return all.map((what) => ({ what }));
  const searches = [...pairs(main, towns).slice(0, Math.max(main.length, towns.length)), ...pairs(titles, towns), ...all.flatMap((what) => towns.map((where) => ({ what, where, distance: '20' })))];
  return [...new Map(searches.map((search) => [`${search.what}|${search.where}`, search])).values()].slice(0, limit);
}

async function adzuna(read: Reader, tracks: SearchTrack[], maxAgeDays: number, keys: Keys) {
  try {
    return await each(adzunaSearches(tracks), async (query) => {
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
 * Reads every enabled source at the same time. A source that fails is reported and never stops the others; only an abort does.
 * Reports use the same names as Posting.source: the job sites, and the career-page system for company boards.
 */
export async function collect(options: { settings: JobSettings; tracks: SearchTrack[]; companies: Company[]; signal: AbortSignal; fetch?: typeof fetch; adzuna?: Keys }): Promise<{ postings: Posting[]; reports: SourceReport[]; companies: Company[] }> {
  const { settings, companies, signal } = options, tracks = options.tracks.filter((track) => track.enabled);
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
  async function board(company: Company): Promise<{ company: Company; postings: Posting[] }> {
    const { error: _, ...known } = company, checkedAt = new Date().toISOString();
    try {
      const { postings, open } = await readBoard(company, company, read, keywords, fit);
      return { company: { ...known, checkedAt, openJobs: open }, postings };
    } catch (error) {
      signal.throwIfAborted();
      return { company: { ...known, checkedAt, error: safeMessage(error) }, postings: [] };
    }
  }
  const wanted = settings.sources.companies ? companies.filter((company) => company.enabled) : [];
  const [sites, boards] = await Promise.all([
    Promise.all([
      ...(settings.sources.arbeitnow ? [site('arbeitnow', () => arbeitnow(read, settings.maxAgeDays))] : []),
      ...(settings.sources.himalayas ? [site('himalayas', () => himalayas(read, tracks))] : []),
      ...(settings.sources.adzuna && options.adzuna ? [site('adzuna', () => adzuna(read, tracks, settings.maxAgeDays, options.adzuna!))] : []),
    ]),
    Promise.all(wanted.map(board)),
  ]);
  signal.throwIfAborted();
  const reports = sites.map((entry) => entry.report);
  for (const provider of new Set(wanted.map((company) => company.provider))) {
    const own = boards.filter((entry) => entry.company.provider === provider), failed = own.filter((entry) => entry.company.error);
    const names = failed.slice(0, 5).map((entry) => entry.company.name).join(', ') + (failed.length > 5 ? ` and ${failed.length - 5} more` : '');
    reports.push({
      source: provider, status: failed.length === own.length ? 'failed' : 'ok', fetched: own.reduce((sum, entry) => sum + entry.postings.length, 0), kept: 0,
      ...(failed.length ? { error: `Could not read ${failed.length === 1 ? 'the career page' : 'the career pages'} of ${names}.` } : {}),
    });
  }
  const checked = new Map(boards.map((entry) => [entry.company.id, entry.company]));
  return { postings: [...sites, ...boards].flatMap((entry) => entry.postings), reports, companies: companies.map((company) => checked.get(company.id) ?? company) };
}
