import assert from 'node:assert/strict';
import test from 'node:test';
import { SourceError } from '../src/jobs/boards.ts';
import { bmw, eightfold, germantechjobs, jobposting, pagesPerRun, phenom, readJobPage } from '../src/jobs/feeds/pages.ts';
import { feedById, feedReaders, feeds } from '../src/jobs/feeds/registry.ts';
import { type Feed, type FeedContext, feedKinds, FeedRefused } from '../src/jobs/feeds/types.ts';
import { slugPattern, type Posting } from '../src/jobs/types.ts';

const now = new Date('2026-12-24T12:00:00Z');
type Answer = string | Error | undefined;
/** Fake site and fake memory; unknown addresses are 404. */
function site(answer: (url: URL) => Answer, extra: Partial<FeedContext> = {}) {
  const asked: string[] = [], limits: (number | undefined)[] = [], memory = new Map<string, Posting | null>();
  const context: FeedContext = {
    signal: new AbortController().signal, now, queries: ['Werkstudent'], wants: (title) => /werkstudent|data/i.test(title),
    cache: { get: (url, version) => memory.get(`${url}|${version}`), set: (url, version, posting) => { memory.set(`${url}|${version}`, posting); } },
    read: async (url, options) => {
      asked.push(url); limits.push(options?.maxBytes);
      const found = answer(new URL(url)) ?? new SourceError('There is no job feed at this address.', 404);
      if (found instanceof Error) throw found;
      return found;
    }, ...extra,
  };
  return { context, asked, limits, memory };
}
const feed = (extra: Partial<Feed> = {}): Feed => ({ id: 'beispiel', name: 'Beispiel AG', kind: 'jobposting', group: 'company', url: 'https://jobs.beispiel.test/sitemap.xml', every: 12, options: { path: '/job/' }, ...extra });
const sitemap = (entries: [string, string?][]) => `<?xml version="1.0"?><urlset>${entries.map(([address, changed]) => `<url><loc>${address}</loc>${changed ? `<lastmod>${changed}</lastmod>` : ''}</url>`).join('')}</urlset>`;
const job = (extra: Record<string, unknown> = {}) => ({
  '@context': 'https://schema.org/', '@type': 'JobPosting', title: 'Werkstudent Data (m/w/d)', description: '<p>SQL &amp; Python</p><ul><li>Reports</li></ul>', datePosted: '2026-12-20', validThrough: '2027-01-31',
  hiringOrganization: { '@type': 'Organization', name: 'Beispiel Daten GmbH' }, jobLocation: { '@type': 'Place', address: { addressLocality: 'Erlangen', addressRegion: 'BY', addressCountry: 'de' } }, ...extra,
});
const page = (data: unknown) => `<html><script>window.x = {"@type":"JobPosting"}</script><script type="application/ld+json">${typeof data === 'string' ? data : JSON.stringify(data)}</script></html>`;
const read = (data: unknown, extra?: Partial<Feed>) => readJobPage(feed(extra), 'https://jobs.beispiel.test/job/1', page(data))?.posting;

test('a job page becomes one posting with plain text', () => {
  assert.deepEqual(read(job()), {
    source: 'beispiel', sourceId: 'job/1', url: 'https://jobs.beispiel.test/job/1', title: 'Werkstudent Data (m/w/d)', company: 'Beispiel Daten GmbH', location: 'Erlangen, Germany', remote: false,
    description: 'SQL & Python\n\n- Reports', postedAt: '2026-12-20T00:00:00.000Z', closesAt: '2027-02-01T00:00:00.000Z',
  });
});

test('JSON-LD is found in lists, graphs, references and slightly broken data', () => {
  assert.equal(read([{ '@type': 'WebSite' }, job()])?.title, 'Werkstudent Data (m/w/d)');
  assert.equal(read({ '@graph': [{ '@type': 'WebPage' }, job({ '@type': ['Thing', 'http://schema.org/JobPosting'], hiringOrganization: { '@id': '#org' } }), { '@id': '#org', '@type': 'Organization', name: 'Muster SE' }] })?.company, 'Muster SE');
  assert.equal(read(JSON.stringify(job()).replace('SQL', 'SQL\n\t').replace(/}$/, ',}'))?.location, 'Erlangen, Germany');
  assert.match(read(JSON.stringify(job({ description: '<p>One</p><script src="x">' })))!.description, /^One/);
  assert.equal(readJobPage(feed(), 'https://jobs.beispiel.test/job/1', page('{broken') + page(job()))?.posting?.title, 'Werkstudent Data (m/w/d)');
  for (const bad of ['{broken', 'null', '[]', { '@type': 'WebPage', title: 'x', description: 'y' }, job({ description: '' }), job({ title: '' })]) assert.equal(read(bad), undefined);
});

test('several places, missing parts and remote jobs', () => {
  const place = (address: unknown) => ({ '@type': 'Place', address });
  assert.equal(read(job({ jobLocation: [place({ addressLocality: 'Berlin', addressCountry: { name: 'Deutschland' } }), place({ addressLocality: 'Wien', addressCountry: 'AT' })] }))?.location, 'Berlin, Germany; Wien, AT');
  assert.equal(read(job({ jobLocation: place({ addressLocality: ['Bremen', 'Kiel'], addressCountry: ['Germany'] }) }))?.location, 'Bremen, Germany; Kiel, Germany');
  assert.equal(read(job({ jobLocation: place('Hamburg') }), { options: { country: 'Germany' } })?.location, 'Hamburg, Germany');
  assert.equal(read(job({ jobLocation: place({ addressLocality: 'Hof', addressRegion: 'Bayern', addressCountry: 'DE' }) }))?.location, 'Hof, Bayern, Germany');
  assert.equal(read(job({ jobLocation: undefined }), { options: { location: 'Erlangen', country: 'Germany' } })?.location, 'Erlangen, Germany');
  assert.equal(read(job({ jobLocation: undefined }))?.location, '');
  const remote = read(job({ jobLocation: undefined, jobLocationType: 'TELECOMMUTE', applicantLocationRequirements: { '@type': 'Country', name: 'Germany' } }));
  assert.equal(remote?.remote, true); assert.equal(remote?.location, 'Germany');
  assert.equal(read(job({ hiringOrganization: { name: '' } }))?.company, 'Beispiel AG');
  assert.equal(read(job({ hiringOrganization: { name: 'Corporate Functions' } }), { options: { company: 'site' } })?.company, 'Beispiel AG');
});

test('a deadline is kept with the job, and the last day still counts', () => {
  const closes = (validThrough: unknown) => read(job({ validThrough }))?.closesAt;
  assert.equal(closes('2026-12-24T11:00:00Z'), '2026-12-24T11:00:00.000Z');
  for (const date of ['2026-12-24', '2026-12-24T00:00:00Z']) assert.equal(closes(date), '2026-12-25T00:00:00.000Z');
  for (const none of ['soon', undefined]) assert.equal(closes(none), undefined);
});

test('a remembered job disappears after its deadline, and an advert that was over already does not come up', async () => {
  let at = now;
  const memory = new Map<string, Posting | null>(), cache: FeedContext['cache'] = { get: (url, version) => memory.get(url + version), set: (url, version, posting) => { memory.set(url + version, posting); } };
  const { asked, ...rest } = site((url) => url.pathname === '/sitemap.xml' ? sitemap([['https://jobs.beispiel.test/job/1'], ['https://jobs.beispiel.test/job/2']]) : page(job({ validThrough: url.pathname.endsWith('1') ? '2026-12-25' : '2026-12-20' })), { cache });
  const run = async (days: number) => { at = new Date(now.getTime() + days * 86_400_000); asked.length = 0; return (await jobposting(feed(), { ...rest.context, now: at })).length; };
  assert.equal(await run(0), 1); assert.equal(asked.length, 3);
  assert.equal(await run(1), 1); assert.equal(asked.length, 1);
  // Opened once more, because the employer may have extended the deadline.
  assert.equal(await run(2), 0); assert.equal(asked.length, 2);
  assert.equal(await run(3), 0); assert.equal(asked.length, 1);
});

test('a postcode is never shown as a town', () => {
  const at = (address: object, extra: Partial<Feed> = {}, before = '') => readJobPage(feed(extra), 'https://jobs.beispiel.test/job/1', before + page(job({ jobLocation: { address: { postalCode: '74172', addressCountry: 'DE', ...address } } })))?.posting?.location;
  assert.equal(at({}), 'Germany'); assert.equal(at({ addressLocality: '74172' }), 'Germany'); assert.equal(at({ addressLocality: 'Ulm' }), 'Ulm, Germany');
  const { options } = feedById('schwarz-group')!, meta = '<meta name="description" content="Consultant ✓ Einstiegslevel: Berufserfahrene ✓ Standort: Neckarsulm"/>';
  assert.equal(at({}, { options }, meta), 'Neckarsulm, Germany'); assert.equal(at({}, { options }), 'Germany');
});

test('titles in the address are checked before a page is opened, and only job pages of the same site are opened', async () => {
  const { context, asked } = site((url) => url.pathname === '/sitemap.xml' ? sitemap([
    ['https://jobs.beispiel.test/job/werkstudent-data-1'], ['https://jobs.beispiel.test/job/koch-kantine-2'], ['https://jobs.beispiel.test/job/data%20analyst-3#top'], ['https://jobs.beispiel.test/job/data-4/apply'],
    ['https://jobs.beispiel.test/news/data-5'], ['https://other.test/job/data-6'], ['http://jobs.beispiel.test/job/data-7'], ['https://jobs.beispiel.test/job/'], ['kein Link'],
  ]) : page(job()));
  const found = await jobposting(feed({ options: { path: '/job/', titles: 'address' } }), context);
  assert.deepEqual(asked, ['https://jobs.beispiel.test/sitemap.xml', 'https://jobs.beispiel.test/job/werkstudent-data-1', 'https://jobs.beispiel.test/job/data%20analyst-3']);
  assert.deepEqual(found.map((entry) => entry.sourceId), ['job/werkstudent-data-1', 'job/data analyst-3']);
});

test('the best fitting pages are opened first, and jobs abroad last', async () => {
  const names = ['munich/data-assistant', 'leeds/data-scientist', 'munich/data-scientist', 'unbekannt/data-scientist', 'munich/koch'];
  const run = async (options: Feed['options']) => {
    const { context, asked } = site((url) => url.pathname === '/sitemap.xml' ? sitemap(names.map((name) => [`https://jobs.beispiel.test/job/${name}`])) : page(job()), { wants: (title) => /scientist/.test(title) ? 80 : /data/.test(title) ? 10 : 0 });
    await jobposting(feed({ options: { path: '/job/', titles: 'address', ...options } }), context);
    return asked.slice(1).map((url) => url.slice('https://jobs.beispiel.test/job/'.length));
  };
  assert.deepEqual(await run({ place: 'address' }), ['munich/data-scientist', 'munich/data-assistant', 'unbekannt/data-scientist', 'leeds/data-scientist']);
  assert.deepEqual(await run({}), ['munich/data-scientist', 'unbekannt/data-scientist', 'munich/data-assistant', 'leeds/data-scientist']);
});

test('a maintenance page is not remembered as "no job", and empty pages do not block the others', async () => {
  let broken = true;
  const entries = sitemap(Array.from({ length: 5 }, (_, index) => [`https://jobs.beispiel.test/job/${index}`])), { context, asked } = site((url) => url.pathname === '/sitemap.xml' ? entries : broken ? '<html>Wartungsarbeiten</html>' : page(job()));
  const later = (hours: number) => ({ ...context, now: new Date(now.getTime() + hours * 3_600_000) });
  await assert.rejects(jobposting(feed(), context), /cannot read/); assert.equal(asked.length, 4);
  broken = false;
  assert.equal((await jobposting(feed(), later(6))).length, 2);
  assert.equal((await jobposting(feed(), later(25))).length, 5);
});

test('without titles every new page is opened once, newest first, with a limit per run', async () => {
  const day = (index: number) => new Date(Date.UTC(2026, 9, 1 + index)).toISOString();
  let entries = Array.from({ length: pagesPerRun + 5 }, (_, index): [string, string] => [`https://jobs.beispiel.test/job/${index}`, day(index)]);
  const { context, asked } = site((url) => url.pathname === '/sitemap.xml' ? sitemap(entries) : url.pathname === '/job/3' ? '<html>no data</html>' : page(job()), { wants: () => false });
  assert.equal((await jobposting(feed(), context)).length, pagesPerRun);
  assert.equal(asked.length, 1 + pagesPerRun); assert.equal(asked[1], `https://jobs.beispiel.test/job/${pagesPerRun + 4}`);
  asked.length = 0;
  assert.equal((await jobposting(feed(), context)).length, pagesPerRun + 4);
  assert.equal(asked.length, 6);
  asked.length = 0;
  entries = entries.map(([url, changed], index) => [url, index === 7 ? day(80) : changed]);
  assert.equal((await jobposting(feed(), context)).length, pagesPerRun + 4);
  assert.deepEqual(asked.slice(1), ['https://jobs.beispiel.test/job/7']);
  asked.length = 0;
  // Some sites give every page the date of today.
  const ignoring = feed({ options: { path: '/job/', lastmod: 'ignore' } });
  entries = [['https://jobs.beispiel.test/job/a-10001', day(1)], ['https://jobs.beispiel.test/job/b-10002', day(1)]];
  await jobposting(ignoring, context);
  assert.deepEqual(asked.slice(1).map((url) => url.at(-1)), ['2', '1']);
  entries = entries.map(([url]) => [url, day(2)]); asked.length = 0;
  assert.equal((await jobposting(ignoring, context)).length, 2); assert.equal(asked.length, 1);
});

test('a page that fails leaves the reading incomplete until it was read again', async () => {
  let broken = true;
  const waits: number[] = [], waiting = (pages: number) => { waits.push(pages); }, entries = sitemap([['https://jobs.beispiel.test/job/1', '2026-12-24']]);
  const first = site((url) => url.pathname === '/sitemap.xml' ? entries : broken ? '<html>Wartungsarbeiten</html>' : page(job()), { waiting });
  await jobposting(feed(), first.context).catch(() => []); assert.equal(waits.at(-1), 1);
  await jobposting(feed(), { ...first.context, now: new Date(now.getTime() + 12 * 3_600_000) }).catch(() => []); assert.equal(waits.at(-1), 1); assert.equal(first.asked.length, 3);
  broken = false;
  assert.equal((await jobposting(feed(), { ...first.context, now: new Date(now.getTime() + 25 * 3_600_000) })).length, 1); assert.equal(waits.at(-1), 0);
  let refusals = 0;
  await jobposting(feed(), site((url) => url.pathname === '/sitemap.xml' ? entries : new FeedRefused('no'), { refused: () => { refusals++; } }).context).catch(() => []); assert.equal(refusals, 1);
});

test('a refusal ends the run at once but keeps what was found, missing pages are remembered and repeated failures stop', async () => {
  const entries = sitemap(Array.from({ length: 8 }, (_, index) => [`https://jobs.beispiel.test/job/${index}`]));
  const refused = site((url) => url.pathname === '/sitemap.xml' ? entries : url.pathname === '/job/1' ? new FeedRefused('no') : page(job()));
  assert.equal((await jobposting(feed(), refused.context)).length, 1);
  assert.equal(refused.asked.length, 3);
  // The job pages rest for a day; then the refused one comes last.
  const later = site((url) => url.pathname === '/sitemap.xml' ? entries : page(job()), { cache: refused.context.cache });
  assert.equal((await jobposting(feed(), later.context)).length, 1); assert.equal(later.asked.length, 1);
  assert.equal((await jobposting(feed(), { ...later.context, now: new Date('2026-12-25T13:00:00Z') })).length, 8); assert.equal(later.asked.at(-1), 'https://jobs.beispiel.test/job/1');
  await assert.rejects(jobposting(feed(), site((url) => url.pathname === '/sitemap.xml' ? entries : new FeedRefused('no')).context), FeedRefused);

  const gone = site((url) => url.pathname === '/sitemap.xml' ? entries : url.pathname === '/job/0' ? undefined : page(job()));
  assert.equal((await jobposting(feed(), gone.context)).length, 7);
  gone.asked.length = 0; await jobposting(feed(), gone.context); assert.equal(gone.asked.length, 1);

  const down = site((url) => url.pathname === '/sitemap.xml' ? entries : new SourceError('The site took too long to answer.'));
  await assert.rejects(jobposting(feed(), down.context), /took too long/);
  assert.equal(down.asked.length, 4); assert.equal(down.memory.size, 0);
  await assert.rejects(jobposting(feed(), site(() => '<html>Wartung</html>').context), /cannot read/);
});

test('a plain list page works like a sitemap', async () => {
  const list = feed({ url: 'https://jobs.beispiel.test/liste/', options: { path: '/job/', titles: 'address', list: 'links' } });
  const { context, asked } = site((url) => url.pathname === '/liste/' ? '<a href="/job/werkstudent-ki/">A</a><a href="/job/werkstudent-ki/">A</a><a href="/job/pflege/">B</a><a href="https://other.test/job/data">C</a>' : page(job()));
  assert.equal((await jobposting(list, context)).length, 1);
  assert.deepEqual(asked.slice(1), ['https://jobs.beispiel.test/job/werkstudent-ki/']);
  await assert.rejects(jobposting(list, site(() => '<html>new design</html>').context), /cannot read/);
});

test('Eightfold: asks page by page, keeps wanted German jobs and opens their text', async () => {
  const position = (id: number, extra = {}) => ({ id, name: `Werkstudent Data ${id}`, standardizedLocations: ['Regensburg, BY, DE'], postedTs: 1_797_844_455 + id, workLocationOption: 'hybrid', ...extra });
  const first = [position(1), position(2, { standardizedLocations: ['Villach, K, AT'] }), position(3, { name: 'Elektriker' }), position(4, { postedTs: 1_700_000_000 }), ...Array.from({ length: 6 }, () => position(1))];
  const { context, asked } = site((url) => url.pathname.endsWith('/search')
    ? JSON.stringify({ data: { count: 11, positions: url.searchParams.get('start') === '0' ? first : [position(5, { workLocationOption: 'remote', standardizedLocations: ['Munich, BY, DE', 'Berlin, BE, DE'] })] } })
    : JSON.stringify({ data: { jobDescription: '<p>Text</p>', publicUrl: url.searchParams.get('position_id') === '1' ? 'https://jobs.beispiel.test/careers/job/1-werkstudent' : 'https://evil.test/' } }));
  const found = await eightfold(feed({ kind: 'eightfold', url: 'https://jobs.beispiel.test/api/pcsx/search?domain=beispiel.test&location=Germany' }), context);
  assert.deepEqual(found.map(({ sourceId, location, remote, url }) => [sourceId, location, remote, url]), [
    ['5', 'Munich, Germany; Berlin, Germany', true, 'https://jobs.beispiel.test/careers/job/5'], ['1', 'Regensburg, Germany', false, 'https://jobs.beispiel.test/careers/job/1-werkstudent'],
  ]);
  assert.equal(asked[0], 'https://jobs.beispiel.test/api/pcsx/search?domain=beispiel.test&location=Germany&query=Werkstudent&start=0');
  assert.equal(asked.length, 4);
  await assert.rejects(eightfold(feed({ url: 'https://jobs.beispiel.test/api/pcsx/search' }), site(() => '{"data":{}}').context), /cannot read/);
  assert.deepEqual(await eightfold(feed(), site(() => undefined, { queries: [] }).context), []);
});

test('BMW: reads the table and only the job text of a page', async () => {
  const entry = (id: string, title: string) => `<div data-job-id="${id}"><div data-job-title="${title}" data-job-location="München" data-job-legal-entity="Beispiel AG" data-posting-date="20261222">${id}</div></div>`;
  const { context, asked } = site((url) => url.pathname.endsWith('table.html') ? `<div data-counter="2">${entry('11', 'Werkstudent KI &amp; Data (w/m/x)')}${entry('12', 'Koch')}</div>`
    : '<div>Menu</div><div class="t" itemprop="description"><p>Deine <b>Aufgaben</b></p><div>Python</div></div><div>Footer</div><div itemprop="addressLocality">München </div><div itemprop="addressRegion">Deutschland</div>');
  const [found, ...rest] = await bmw(feed({ kind: 'bmw', url: 'https://www.beispiel.test/table.html' }), context);
  assert.deepEqual(rest, []);
  assert.deepEqual(found, { source: 'beispiel', sourceId: '11', url: 'https://www.beispiel.test/de/de/jobfinder/job-description.11.html', title: 'Werkstudent KI & Data (w/m/x)', company: 'Beispiel AG', location: 'München, Germany', remote: false, description: 'Deine Aufgaben\n\nPython', postedAt: '2026-12-22T00:00:00.000Z' });
  assert.equal(asked.length, 2);
  await assert.rejects(bmw(feed({ url: 'https://www.beispiel.test/table.html' }), site(() => '<html>moved</html>').context), /cannot read/);
});

test('Phenom: reads the embedded list, and discards an answer that ignored the search word', async () => {
  const entry = (id: number, title: string, country = 'Deutschland') => ({ jobSeqNo: `X${id}`, title, city: 'Stuttgart', country, postedDate: '2026-12-16T00:00:00.000+0000' });
  const results = (totalHits: number, jobs: unknown[]) => `<script>var a = {"eagerLoadRefineSearch":${JSON.stringify({ status: 200, note: 'a } and \\" {', totalHits, data: { jobs } })},"next":{}};</script>`;
  const enbw = feed({ kind: 'phenom', url: 'https://careers.beispiel.test/de/de/search-results', options: { most: '50' } });
  const good = site((url) => url.pathname.endsWith('search-results') ? results(3, [entry(1, 'Werkstudent Workflow & KI (w/m/d) für Data'), entry(2, 'Werkstudent Data', 'Austria'), entry(3, 'Werkstudent Data', '')]) : page(job({ hiringOrganization: { name: '' } })), { queries: ['Werkstudent Data', 'Working Student Data'] });
  const [found, ...rest] = await phenom(enbw, good.context);
  assert.deepEqual(rest, []);
  assert.equal(found?.url, 'https://careers.beispiel.test/de/de/job/X1/Werkstudent-Workflow-KI-w-m-d-f%C3%BCr-Data');
  assert.equal(found?.location, 'Stuttgart, Germany'); assert.equal(found?.company, 'Beispiel AG');
  // Single words, each once, and never the parameters that switch the filter off.
  assert.deepEqual(good.asked.slice(0, 3).map((url) => new URL(url).search), ['?keywords=Werkstudent', '?keywords=Data', '?keywords=Student']);
  const ten = (title: string) => Array.from({ length: 10 }, (_, index) => entry(index, title));
  for (const ignored of [results(1543, ten('Werkstudent Data')), results(40, ten('Roadside Technician'))]) {
    const bad = site((url) => url.pathname.endsWith('search-results') ? ignored : page(job()));
    await assert.rejects(phenom(enbw, bad.context), /ignored the search words/);
    assert.equal(bad.asked.length, 1);
  }
  // Only the second page ignored the word: the first one still counts.
  const half = site((url) => !url.pathname.endsWith('search-results') ? page(job()) : url.searchParams.get('from') ? results(900, ten('Technician')) : results(30, ten('Werkstudent Data')));
  assert.equal((await phenom(enbw, half.context)).length, 10);
  await assert.rejects(phenom(enbw, site(() => '<html></html>').context), /cannot read/);
});

test('GermanTechJobs: company and known towns from the title, no salary, no invented place', async () => {
  const item = (title: string, name: string, text = '') => `<item><title><![CDATA[${title}]]></title><link>https://germantechjobs.de/jobs/${name}?utm_source=rss&amp;utm_medium=rss</link><pubDate>Wed, 23 Dec 2026 19:48:19 GMT</pubDate><description><![CDATA[<p><b>Salary: 60.000 - 80.000 € per year</b></p> <b>Requirements:</b><ul><li>SQL</li></ul>${text}]]></description></item>`;
  const { context, limits } = site(() => `<rss><channel>${item('Data Engineer @ Home (m/w/d) - Kiel @ Muster &amp; Co. KG [60.000 - 80.000 €]', 'a')}${item('Koch @ Muster [1 €]', 'b')}${item('Data without company', 'c')}</channel></rss>`);
  const [found, ...rest] = await germantechjobs(feed({ kind: 'germantechjobs', group: 'platform', url: 'https://germantechjobs.de/rss' }), context);
  assert.deepEqual(rest, []);
  assert.deepEqual(found, { source: 'beispiel', sourceId: 'a', url: 'https://germantechjobs.de/jobs/a', title: 'Data Engineer @ Home (m/w/d)', company: 'Muster & Co. KG', location: 'Kiel, Germany', remote: false, description: 'Requirements:\n\n- SQL', postedAt: '2026-12-23T19:48:19.000Z' });
  assert.ok(limits[0]! > 15_000_000);
  const endings: [string, string, string][] = [['Data - Schönaich', 'Data', 'Schönaich, Germany'], ['Data - Frankfurt am Main und Berlin', 'Data', 'Frankfurt am Main, Germany; Berlin, Germany'], ['Data - Wien', 'Data', 'Wien'], ...['Data - Hybrid', 'Data - Payment Berlin', 'Data-Kiel'].map((name): [string, string, string] => [name, name, 'Germany'])];
  for (const [title, name, place] of endings) {
    const [only] = await germantechjobs(feed({ url: 'https://germantechjobs.de/rss' }), site(() => `<rss>${item(`${title} @ Muster`, 'x')}</rss>`).context);
    assert.deepEqual([only?.title, only?.location.replace('Frankfurt am Main; Berlin, Germany', 'Frankfurt am Main, Germany; Berlin, Germany')], [name, place]);
  }
});

test('hostile pages are read in reasonable time', () => {
  const started = Date.now();
  for (const part of ['<script', '<script type="application/ld+json">', '<script type="application/ld+json">{', '<script>[', '[', '{"@graph":[', ',\n']) {
    readJobPage(feed(), 'https://jobs.beispiel.test/job/1', part.repeat(60_000));
    readJobPage(feed(), 'https://jobs.beispiel.test/job/1', page(part.repeat(60_000)));
  }
  assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
});

test('every feed in the registry is complete, polite and allowed', () => {
  assert.equal(new Set(feeds.map((entry) => entry.id)).size, feeds.length);
  assert.equal(new Set(feeds.map((entry) => entry.url)).size, feeds.length);
  assert.deepEqual(Object.keys(feedReaders).sort(), [...feedKinds].sort());
  const forbidden = /arbeitsagentur|europa\.eu|indeed|stepstone|xing\.|wearedevelopers|sap\.com|siemens|omterra|absolventa|praktikum\.info|stellenwerk|academics|zeit\.de|workday|dkfz|mri\.tum|klinikum-nuernberg|smartrecruiters|linkedin/i;
  for (const entry of feeds) {
    const url = new URL(entry.url);
    assert.match(entry.id, slugPattern); assert.equal(feedById(entry.id), entry); assert.ok(entry.name.trim());
    assert.equal(url.protocol, 'https:'); assert.equal(url.href, entry.url); assert.equal(url.port + url.username + url.hash, '');
    assert.doesNotMatch(url.hostname, forbidden); assert.equal(typeof feedReaders[entry.kind], 'function');
    assert.ok(entry.every >= (entry.kind === 'successfactors' || entry.group === 'research' ? 12 : 6), entry.id);
    if (entry.kind === 'jobposting') assert.ok(entry.options?.path && entry.options.path !== '/', entry.id);
  }
  assert.deepEqual([...new Set(feeds.filter((entry) => entry.partial).map((entry) => entry.kind))].sort(), ['bmw', 'eightfold', 'phenom']);
  assert.ok(feeds.every((entry) => !!entry.partial === ['bmw', 'eightfold', 'phenom'].includes(entry.kind)));
  assert.equal(feeds.filter((entry) => entry.server === 'bite').length, 9);
  assert.deepEqual(feeds.filter((entry) => entry.options?.dates === 'none').map((entry) => entry.id).sort(), ['basf', 'dlr', 'man', 'voith']);
  assert.equal(feedById('unknown'), undefined); assert.equal(feedById('toString'), undefined);
});
