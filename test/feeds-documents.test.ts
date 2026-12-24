import assert from 'node:assert/strict';
import test from 'node:test';
import { SourceError } from '../src/jobs/boards.ts';
import { anyDate } from '../src/jobs/feeds/dates.ts';
import { dvinci, successfactors, syndication, teamtailor } from '../src/jobs/feeds/documents.ts';
import { createFeedReader } from '../src/jobs/feeds/reader.ts';
import { feedById, feedReaders } from '../src/jobs/feeds/registry.ts';
import { type Feed, type FeedContext, FeedRefused } from '../src/jobs/feeds/types.ts';
import type { Posting } from '../src/jobs/types.ts';

const feed = (kind: Feed['kind'], url: string, extra: Partial<Feed> = {}): Feed => ({ id: 'beispiel', name: 'Beispiel AG', kind, group: 'company', url, every: 12, ...extra });
/** A site made of fixed answers; an address without one is 404. */
function site(answers: Record<string, string | Error>, extra: Partial<FeedContext> = {}) {
  const opened: string[] = [], pages = new Map<string, Posting | null>();
  const context: FeedContext = {
    signal: new AbortController().signal, now: new Date('2026-12-24T12:00:00Z'), queries: [], wants: () => true,
    cache: { get: (url, version) => pages.get(`${version} ${url}`), set: (url, version, posting) => { pages.set(`${version} ${url}`, posting); } },
    async read(url) {
      opened.push(url);
      const found = answers[url] ?? new SourceError('There is no job feed at this address.', 404);
      if (found instanceof Error) throw found;
      return found;
    },
    ...extra,
  };
  return { context, opened, pages };
}
const rss = (items: string) => `<?xml version="1.0"?><rss version="2.0"><channel><title>Alle Jobs</title>${items}</channel></rss>`;

test('anyDate reads every format of the feeds and rejects the rest', () => {
  const good: [unknown, string][] = [
    ['2026-12-21', '2026-12-21T00:00:00.000Z'], ['2026-12-03T23:00Z', '2026-12-03T23:00:00.000Z'], ['2026-12-21T15:00:00+01:00', '2026-12-21T14:00:00.000Z'],
    ['Tue, 22 Dec 2026 09:51:32 +0100', '2026-12-22T08:51:32.000Z'], ['3 Aug 2026 07:00 GMT', '2026-08-03T07:00:00.000Z'], ['Wed, 21 Oct 26 10:00:00 CEST', '2026-10-21T08:00:00.000Z'],
    ['Thu Nov 26 00:00:00 UTC 2026', '2026-11-26T00:00:00.000Z'], ['Mon Nov 02 08:30:00 CET 2026', '2026-11-02T07:30:00.000Z'],
    ['20261126', '2026-11-26T00:00:00.000Z'], [20261126, '2026-11-26T00:00:00.000Z'], [1_797_861_600, '2026-12-21T14:00:00.000Z'], ['1797861600', '2026-12-21T14:00:00.000Z'], [1_797_861_600_000, '2026-12-21T14:00:00.000Z'],
  ];
  for (const [value, expected] of good) assert.equal(anyDate(value), expected, String(value));
  for (const bad of ['', 'soon', '20261340', '20260231', '31 Feb 2026', '32 Dec 2026', 'Thu Foo 26 00:00:00 UTC 2026', '5', 0, NaN, null, undefined, {}, [], '1 '.repeat(100_000), '10 Dec 1026']) assert.equal(anyDate(bad), undefined, String(bad).slice(0, 40));
});

test('the reader asks one host once at a time with a pause, and other hosts meanwhile', async () => {
  const active = new Map<string, number>(), starts: { host: string; at: number }[] = [], ends: { host: string; at: number }[] = [], inits: RequestInit[] = [];
  const read = createFeedReader({ signal: new AbortController().signal, pause: 60, fetch: (async (input: string, init: RequestInit) => {
    const host = new URL(input).host;
    inits.push(init);
    active.set(host, (active.get(host) ?? 0) + 1);
    assert.equal(active.get(host), 1);
    starts.push({ host, at: performance.now() });
    await new Promise((resolve) => setTimeout(resolve, 20));
    active.set(host, 0);
    ends.push({ host, at: performance.now() });
    return new Response(input, { status: input.endsWith('/bad') ? 500 : 200 });
  }) as typeof fetch });
  const results = await Promise.allSettled([read('https://a.example/1'), read('https://a.example/bad'), read('https://a.example/3'), read('https://b.example/1')]);
  assert.deepEqual(results.map((result) => result.status), ['fulfilled', 'rejected', 'fulfilled', 'fulfilled']);
  const own = starts.filter((entry) => entry.host === 'a.example'), done = ends.filter((entry) => entry.host === 'a.example');
  for (const index of [1, 2]) assert.ok(own[index]!.at - done[index - 1]!.at >= 55, `${own[index]!.at - done[index - 1]!.at}`);
  assert.ok(starts.find((entry) => entry.host === 'b.example')!.at < done[0]!.at);
  assert.equal(inits[0]!.redirect, 'error');
  assert.equal((inits[0]!.headers as Record<string, string>)['user-agent'], 'Karva/1.0');
});

test('a refusal stops every further request to that host only', async () => {
  for (const status of [401, 403, 429]) {
    const asked: string[] = [];
    const read = createFeedReader({ signal: new AbortController().signal, pause: 1, fetch: (async (input: string) => { asked.push(input); return new Response('secret', { status: input.includes('a.example') ? status : 200 }); }) as typeof fetch });
    const results = await Promise.allSettled([read('https://a.example/1'), read('https://a.example/2'), read('https://b.example/1')]);
    await assert.rejects(read('https://a.example/3'), (error) => error instanceof FeedRefused && !/secret|example/.test(error.message));
    assert.deepEqual(results.map((result) => result.status), ['rejected', 'rejected', 'fulfilled']);
    assert.deepEqual(asked.sort(), ['https://a.example/1', 'https://b.example/1']);
  }
});

test('hosts on one server share the queue, the pause and a refusal', async () => {
  const asked: { url: string; at: number }[] = [];
  const read = createFeedReader({ signal: new AbortController().signal, pause: 60, fetch: (async (input: string) => { asked.push({ url: input, at: performance.now() }); return new Response(rss(''), { status: input.includes('b.example') ? 429 : 200 }); }) as typeof fetch });
  const results = await Promise.allSettled([read('https://a.example/1', { server: 'eins' }), read('https://b.example/1', { server: 'eins' }), read('https://c.example/1', { server: 'eins' }), read('https://d.example/1')]);
  assert.deepEqual(results.map((result) => result.status), ['fulfilled', 'rejected', 'rejected', 'fulfilled']);
  const [first, second] = ['a', 'b'].map((name) => asked.find(({ url }) => url.includes(`${name}.example`))!.at);
  assert.ok(second! - first! >= 55); assert.ok(!asked.some(({ url }) => url.includes('c.example')));
  // The registry's readers name the server by themselves.
  const servers: (string | undefined)[] = [], { context } = site({}, { read: async (_, options) => { servers.push(options?.server); return '<urlset></urlset>'; } });
  await feedReaders.jobposting(feedById('uni-jena')!, context); await feedReaders.jobposting(feedById('lidl')!, context);
  assert.deepEqual(servers, ['bite', undefined]);
});

test('the reader stops at the size limit, reads Latin-1, and refuses unsafe addresses', async () => {
  let sent = 0;
  const endless = () => new Response(new ReadableStream({ pull(controller) { sent += 1000; controller.enqueue(new Uint8Array(1000)); } }));
  const asked: string[] = [];
  const read = createFeedReader({ signal: new AbortController().signal, pause: 0, fetch: (async (input: string) => {
    asked.push(input);
    if (input.endsWith('/latin')) return new Response(Uint8Array.of(0x4d, 0xfc, 0x6e), { headers: { 'content-type': 'text/html; charset=ISO-8859-1' } });
    if (input.endsWith('/declared')) return new Response(Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><a>Mün</a>', 'latin1'));
    return input.endsWith('/odd') ? new Response('Mün', { headers: { 'content-type': 'text/html; charset=utf-7' } }) : endless();
  }) as typeof fetch });
  await assert.rejects(read('https://a.example/big', { maxBytes: 5000 }), /too large/);
  assert.ok(sent < 20_000);
  assert.equal(await read('https://a.example/latin'), 'Mün');
  assert.match(await read('https://a.example/declared'), /<a>Mün<\/a>/);
  assert.equal(await read('https://a.example/odd'), 'Mün');
  const count = asked.length;
  for (const bad of ['http://a.example/', 'https://127.0.0.1/', 'https://[::1]/', 'https://localhost/', 'https://u:p@a.example/', 'https://a.example:8443/', 'file:///etc/passwd', 'nonsense']) await assert.rejects(read(bad), /not valid/, bad);
  assert.equal(asked.length, count);
});

test('stopping the search ends waiting requests at once', async () => {
  const stop = new AbortController();
  let asked = 0;
  const read = createFeedReader({ signal: stop.signal, pause: 60_000, fetch: (async () => { asked++; return new Response('ok'); }) as typeof fetch });
  await read('https://a.example/1');
  const waiting = [read('https://a.example/2'), read('https://a.example/3')], began = performance.now();
  setTimeout(() => stop.abort(new Error('stopped')), 10);
  for (const result of await Promise.allSettled(waiting)) assert.equal(result.status === 'rejected' && result.reason.message, 'stopped');
  assert.ok(performance.now() - began < 1000);
  assert.equal(asked, 1);
});

const sfUrl = 'https://jobs.beispiel.example/googlefeed.xml';
const sfItem = (id: string, title: string, location: string, extra = '') => `<item><title>${title} (${location})</title><description><![CDATA[&lt;p&gt;Wir &amp;amp; Sie&lt;/p&gt;&lt;ul&gt;&lt;li&gt;SQL&lt;/li&gt;&lt;/ul&gt;</description><item><title>Falsch</title>]]></description><link>https://jobs.beispiel.example/job/x/${id}/</link><guid isPermaLink="false">${id}</guid><g:id>${id}</g:id><g:expiration_date>2027-01-23</g:expiration_date>${extra}<g:location>${location}</g:location></item>`;
const sfPage = (date: string) => `<html><meta itemprop="datePosted" content="${date}"></html>`;

test('SuccessFactors: employer, place and text come from the feed, the date from the job page', async () => {
  const { context, opened } = site({
    [sfUrl]: rss([sfItem('100', 'Werkstudent Data &amp; AI (m/w/d)', 'Halle (Saale), DE', '<g:employer>Beispiel Software GmbH</g:employer>'), sfItem('150', 'Data Engineer', 'Sant Joan Despí (BCN), ES'), sfItem('300', 'Data Analyst', 'Wolfsburg, DE, 38436'), sfItem('200', 'Fahrer', 'Markham, ON, CA'), '<item><title>Ohne Link (Berlin, DE)</title><g:id>9</g:id></item>'].join('')),
    'https://jobs.beispiel.example/job/x/300/': sfPage('Thu Nov 26 00:00:00 UTC 2026'), 'https://jobs.beispiel.example/job/x/100/': '<html>nothing</html>',
  }, { wants: (title) => /data/i.test(title) });
  const source = feed('successfactors', sfUrl), found = await successfactors(source, context);
  assert.deepEqual(found.map(({ sourceId, title, company, location, postedAt }) => [sourceId, title, company, location, postedAt]), [
    ['300', 'Data Analyst', 'Beispiel AG', 'Wolfsburg, Germany', '2026-11-26T00:00:00.000Z'],
    ['200', 'Fahrer', 'Beispiel AG', 'Markham, ON, Canada', undefined],
    ['150', 'Data Engineer', 'Beispiel AG', 'Sant Joan Despí (BCN), Spain', undefined],
    ['100', 'Werkstudent Data & AI (m/w/d)', 'Beispiel Software GmbH', 'Halle (Saale), Germany', undefined],
  ]);
  assert.match(found[0]!.description, /^Wir & Sie\n\n- SQL/);
  assert.equal(found[0]!.source, 'beispiel');
  assert.ok(!JSON.stringify(found).includes('2027'));
  assert.deepEqual(opened, [sfUrl, 'https://jobs.beispiel.example/job/x/300/', 'https://jobs.beispiel.example/job/x/100/']);
  assert.equal((await successfactors(source, context))[0]!.postedAt, '2026-11-26T00:00:00.000Z');
  assert.equal(opened.length, 4, 'opened pages are not opened again');
});

test('SuccessFactors: few pages per reading, none elsewhere, and a refused page keeps the feed', async () => {
  const items = Array.from({ length: 30 }, (_, index) => sfItem(String(1000 + index), 'Data Analyst', 'Köln'));
  const many = site({ [sfUrl]: rss(items.join('')), ...Object.fromEntries(items.map((_, index) => [`https://jobs.beispiel.example/job/x/${1000 + index}/`, sfPage('Thu Nov 26 00:00:00 UTC 2026')])) });
  const found = await successfactors(feed('successfactors', sfUrl, { options: { country: 'Germany' } }), many.context);
  assert.equal(found[0]!.location, 'Köln, Germany');
  assert.equal((await successfactors(feed('successfactors', sfUrl, { options: { country: 'Germany' } }), site({ [sfUrl]: rss(sfItem('1', 'Data Analyst', 'Almeria')) }).context))[0]!.location, 'Almeria, Spain');
  assert.equal(many.opened.length, 9);
  assert.equal(found.filter((entry) => entry.postedAt).length, 8);
  assert.equal(found[0]!.sourceId, '1029');
  await successfactors(feed('successfactors', sfUrl), many.context);
  assert.equal(many.opened.length, 18, 'the next reading goes on with the rest');

  const other = site({ [sfUrl]: rss(sfItem('1', 'Data', 'Köln').replaceAll('jobs.beispiel.example', 'intern.example') + sfItem('2', 'Data', 'Köln').replace('/job/x', '/talentcommunity/apply')) });
  assert.equal((await successfactors(feed('successfactors', sfUrl), other.context)).length, 2);
  assert.deepEqual(other.opened, [sfUrl]);

  const refusing = site({ [sfUrl]: rss(items.join('')), 'https://jobs.beispiel.example/job/x/1029/': new FeedRefused('no') });
  assert.equal((await successfactors(feed('successfactors', sfUrl), refusing.context)).length, 30, 'the feed counts although one page is closed');
  assert.equal(refusing.opened.length, 2);
  await successfactors(feed('successfactors', sfUrl), refusing.context);
  assert.equal(refusing.opened.length, 3, 'the job pages rest for a day');
  const next = { ...refusing.context, now: new Date('2026-12-25T13:00:00Z') };
  await successfactors(feed('successfactors', sfUrl), next);
  assert.equal(refusing.opened[4], 'https://jobs.beispiel.example/job/x/1028/', 'the refused page does not block the others');
  const none = site({ [sfUrl]: rss(items.join('')) });
  await successfactors(feed('successfactors', sfUrl, { options: { dates: 'none' } }), none.context);
  assert.deepEqual(none.opened, [sfUrl]);
  await assert.rejects(successfactors(feed('successfactors', sfUrl), site({ [sfUrl]: new FeedRefused('no') }).context), FeedRefused);
  await assert.rejects(successfactors(feed('successfactors', sfUrl), site({ [sfUrl]: '<html>Wartung</html>' }).context), /cannot read/);
});

test('SuccessFactors: the account name of a site is not shown as the employer', async () => {
  const items = sfItem('1', 'Fahrer', 'München, DE', '<g:employer>mantruckbu</g:employer>') + sfItem('2', 'Koch', 'München, DE', '<g:employer>RWE</g:employer>');
  assert.deepEqual((await successfactors({ ...feedById('man')!, url: sfUrl }, site({ [sfUrl]: rss(items) }).context)).map((entry) => entry.company), ['RWE', 'MAN Truck & Bus']);
});

test('SuccessFactors sites are read one after another', async () => {
  let active = 0, most = 0;
  const read = async () => { most = Math.max(most, ++active); await new Promise((resolve) => setTimeout(resolve, 5)); active--; return rss(''); };
  await Promise.all(['a', 'b', 'c'].map((name) => successfactors(feed('successfactors', `https://${name}.example/googlefeed.xml`), site({}, { read }).context)));
  assert.equal(most, 1);
});

const dvUrl = 'https://jobs.beispiel.example/jobPublication/list.json';
const opening = (id: number, extra: object = {}) => ({ id, createdDate: '2026-12-03T15:03:26.780Z', company: { name: 'Beispiel Bank GmbH' }, responsibleUser: { lastName: 'Erfunden', email: 'erfunden@beispiel.example' }, locations: [{ name: 'Köln' }, { name: 'München', country: { isoA2: 'DE' }, address: {} }], ...extra });
const publication = (id: number, language: string, jobOpening: object, extra: object = {}) => ({ id, language, position: `Stelle ${id}`, jobPublicationURL: `https://jobs.beispiel.example/${language}/jobs/${id}`, startDate: null, introduction: null, tasks: '<p>Daten pr&uuml;fen</p>', profile: '<ul><li>SQL</li></ul>', jobOpening, ...extra });

test('d.vinci: one language per opening, subsidiaries by name, no recruiter data', async () => {
  const body = JSON.stringify([
    publication(1, 'de', opening(10), { subtitle: 'im Controlling', startDate: '2026-12-20T23:00Z' }), publication(2, 'en', opening(10), { subtitle: 'Finance team', startDate: '2026-12-21T23:00Z' }),
    publication(3, 'de', opening(11)), publication(4, 'de', opening(11)),
    publication(5, 'de', opening(12), { endDate: '2026-12-01T22:59:59.999Z' }), publication(6, 'de', opening(13), { jobPublicationURL: null }),
    publication(7, 'de', opening(14, { locations: [{ name: 'nationwide' }], company: null }), { startDate: '2027-02-01T23:00Z' }), 'junk', null,
  ]);
  const found = await dvinci(feed('dvinci', dvUrl), site({ [dvUrl]: body }).context);
  assert.deepEqual(found.map(({ sourceId, title, company, location, postedAt }) => [sourceId, title, company, location, postedAt]), [
    ['2', 'Stelle 2 – Finance team', 'Beispiel Bank GmbH', 'Köln; München, Germany', '2026-12-21T23:00:00.000Z'],
    ['3', 'Stelle 3', 'Beispiel Bank GmbH', 'Köln; München, Germany', '2026-12-03T15:03:26.780Z'],
    ['4', 'Stelle 4', 'Beispiel Bank GmbH', 'Köln; München, Germany', '2026-12-03T15:03:26.780Z'],
    ['7', 'Stelle 7', 'Beispiel AG', 'Germany', '2026-12-03T15:03:26.780Z'],
  ]);
  assert.equal(found[1]!.description, 'Aufgaben\nDaten prüfen\n\nProfil\n- SQL');
  assert.ok(!/Erfunden|erfunden/.test(JSON.stringify(found)));
  const [research] = await dvinci(feed('dvinci', dvUrl, { group: 'research' }), site({ [dvUrl]: JSON.stringify([publication(1, 'de', opening(10, { company: { name: 'Institut für Beispiele' }, locations: [{ name: 'Karlsruhe (and Eggenstein)', address: { city: 'Karlsruhe', country: { isoA2: 'DE' } } }] }))]) }).context);
  assert.deepEqual([research!.company, research!.location, research!.description.split('\n')[0]], ['Beispiel AG', 'Karlsruhe (and Eggenstein), Germany', 'Institut für Beispiele']);
  for (const bad of ['{}', 'null', '<html>']) await assert.rejects(dvinci(feed('dvinci', dvUrl), site({ [dvUrl]: bad }).context), /cannot read/);
});

test('Teamtailor: places, remote jobs, dates and further pages', async () => {
  const item = (id: number, status = 'hybrid', places = '<tt:location><tt:name>Germany</tt:name><tt:city>Berlin</tt:city><tt:country>Germany</tt:country></tt:location>'.repeat(2)) =>
    `<item><title>Data &amp; KI ${id}</title><description>&lt;p&gt;Text &amp;amp; mehr&lt;/p&gt;</description><pubDate>Tue, 22 Dec 2026 09:51:32 +0100</pubDate><link>https://jobs.beispiel.example/jobs/${id}</link><remoteStatus>${status}</remoteStatus><guid>g-${id}</guid><tt:locations>${places}</tt:locations><tt:role/></item>`;
  const base = 'https://jobs.beispiel.example/jobs.rss', many = Array.from({ length: 100 }, (_, index) => item(index));
  const { context, opened } = site({ [`${base}?per_page=200`]: rss(many.join('')), [`${base}?per_page=200&offset=100`]: rss(item(99) + item(100, 'fully', '')) });
  const found = await teamtailor(feed('teamtailor', base, { options: { country: 'Germany' } }), context);
  assert.equal(found.length, 101);
  assert.equal(opened.length, 2);
  const { description, ...first } = found[0]!;
  assert.deepEqual(first, { source: 'beispiel', sourceId: 'g-0', url: 'https://jobs.beispiel.example/jobs/0', title: 'Data & KI 0', company: 'Beispiel AG', location: 'Berlin, Germany', remote: false, postedAt: '2026-12-22T08:51:32.000Z' });
  assert.equal(description, 'Text & mehr');
  assert.deepEqual([found[100]!.remote, found[100]!.location], [true, 'Germany']);
});

const jsonLd = (extra: object) => `<script>var a = 1;</script><script type="application/ld+json">{"@type":"WebSite"}</script><script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', description: '<p>Der ganze Text\u0001 mit Python</p>', ...extra }).replace('\\u0001', '\r\n')}</script>`;
test('RSS and Atom: short texts are completed from the job page of an allowed site', async () => {
  const mpg = 'https://www.mpg.de/feeds/jobs.rss', url = 'https://www.mpg.de/123/data-scientist';
  const items = (link: string) => `<item><title>Data Scientist</title><link>${link}</link><description>Kurz</description><guid isPermaLink="true">${link}?1797861600</guid><dc:date>2026-12-21T15:00:00+01:00</dc:date></item>`;
  const page = jsonLd({ hiringOrganization: { name: 'Max-Planck-Institut für Beispiele' }, jobLocation: { address: { addressLocality: 'Potsdam', addressCountry: 'DE' } }, validThrough: '2027-01-19' });
  const { context, opened } = site({ [mpg]: rss(items(url) + items('https://fremd.example/123/data')), [url]: page });
  const found = await syndication(feed('syndication', mpg, { group: 'research' }), context);
  assert.deepEqual(found[0], { source: 'beispiel', sourceId: url, url, title: 'Data Scientist', company: 'Max-Planck-Institut für Beispiele', location: 'Potsdam, Germany', remote: false, description: 'Der ganze Text mit Python', postedAt: '2026-12-21T14:00:00.000Z', closesAt: '2027-01-20T00:00:00.000Z' });
  assert.deepEqual([found[1]!.company, found[1]!.location, found[1]!.description], ['Beispiel AG', '', 'Kurz']);
  await syndication(feed('syndication', mpg), context);
  assert.deepEqual(opened, [mpg, url, mpg]);
  assert.equal((await syndication(feed('syndication', mpg), { ...context, now: new Date('2027-01-21T12:00:00Z') })).length, 1, 'gone after the deadline');

  const tub = 'https://www.jobs.tu-berlin.de/stellenausschreibungen.atom';
  const entry = (id: number, updated: string) => `<entry><id>tag:tu:Vacancy/${id}</id><published>2026-12-0${id}T10:00:00+01:00</published><updated>${updated}</updated><link rel="self" href="https://x.example/"/><link rel="alternate" type="text/html" href="https://www.jobs.tu-berlin.de/stellenausschreibungen/${id}"/><title>Studentische Beschäftigung
 mit 40 Monatsstunden</title><summary type="html">&lt;ul&gt;&lt;li&gt;Python lernen&lt;/li&gt;&lt;/ul&gt;</summary><author><name>Fakultät IV, FG Beispiele</name></author></entry>`;
  const atom = site({ [tub]: `<feed xmlns="http://www.w3.org/2005/Atom"><id>x</id><title>Alle</title>${entry(1, '2026-12-01T10:00:00Z')}${entry(2, '2026-12-02T10:00:00Z')}</feed>`, 'https://www.jobs.tu-berlin.de/stellenausschreibungen/2': jsonLd({}) }, { wants: (text) => /python/i.test(text) });
  const jobs = await syndication(feed('syndication', tub, { options: { location: 'Berlin', country: 'Germany' } }), atom.context);
  assert.deepEqual(jobs.map(({ sourceId, title, location, description }) => [sourceId, title, location, description]), [
    ['tag:tu:Vacancy/2', 'Studentische Beschäftigung mit 40 Monatsstunden – FG Beispiele', 'Berlin, Germany', 'Der ganze Text mit Python'],
    ['tag:tu:Vacancy/1', 'Studentische Beschäftigung mit 40 Monatsstunden – FG Beispiele', 'Berlin, Germany', 'Fakultät IV, FG Beispiele\n\n- Python lernen'],
  ]);
  atom.opened.length = 0; await syndication(feed('syndication', tub, { options: { location: 'Berlin', country: 'Germany' } }), atom.context);
  assert.deepEqual(atom.opened, [tub], 'a missing page is not asked for again');

  const plain = 'https://jobs.anders.example/feed.rss', unknown = site({ [plain]: rss(items('https://jobs.anders.example/1/a')) });
  await syndication(feed('syndication', plain), unknown.context);
  assert.deepEqual(unknown.opened, [plain], 'pages of other sites are never opened');
});

test('DFKI: final address, open jobs only, no recruiter', async () => {
  const url = 'https://jobs.dfki.de/utf8/feed?p=1', values = (name: string, ...all: string[]) => ({ name, values: all.map((class_val) => ({ class_val })) });
  const job = (id: number, extra: object = {}) => ({ id, title: 'Researcher (m/w/d)', status: 'open', display_in_list: 'Y', weblink: `https://jobs.dfki.de/de/vacancy/researcher-${id}.html`, publication: { internet: { publish_date: '2026-12-22T00:00:00Z', closing_date: '' } }, recruiter: { full_name: 'Erika Erfunden' }, classifications: { a: values('Stellenausschreibung Titel lang - DE', 'Researcher \u0096 KI-Agenten'), b: values('Standort', 'Berlin', 'Bremen'), c: values('Bereich', 'Lernende Systeme') }, ...extra });
  const body = JSON.stringify({ jobs: [job(1), job(2, { status: 'closed' }), job(3, { publication: { internet: { closing_date: '2026-11-30T00:00:00Z' } } }), job(4, { weblink: 'https://jobs.dfki.de/../../x' })] });
  const found = await syndication(feed('syndication', url, { options: { country: 'Germany' } }), site({ [url]: body }).context);
  assert.deepEqual(found, [{ source: 'beispiel', sourceId: '1', url: 'https://jobs.dfki.de/ausschreibung/researcher-1.html', title: 'Researcher – KI-Agenten', company: 'Beispiel AG', location: 'Berlin, Germany; Bremen, Germany', remote: false, description: 'Lernende Systeme', postedAt: '2026-12-22T00:00:00.000Z' }]);
});

test('hostile feeds stay fast, entities are not expanded and texts are limited', async () => {
  const started = performance.now(), size = 300_000;
  const run = (body: string) => Promise.allSettled([
    successfactors(feed('successfactors', sfUrl), site({ [sfUrl]: body }).context), teamtailor(feed('teamtailor', `${sfUrl}?per_page=200`), site({ [`${sfUrl}?per_page=200`]: body }).context),
    syndication(feed('syndication', sfUrl), site({ [sfUrl]: body }).context), syndication(feed('syndication', sfUrl), site({ [sfUrl]: body.replace('<rss', '<feed') }).context),
  ]);
  for (const part of ['<item>', '<item ', '<item><title>', '<![CDATA[', '</item>', '<entry><link ', '<item><title>a</title></item>', '<item/>', '<tt:location>', '&amp;', '<']) await run(`<rss>${part.repeat(size / part.length)}`);
  await run(`<rss><item><title${' '.repeat(size)}`);
  const page = 'https://www.mpg.de/1/a', index = 'https://www.mpg.de/feeds/jobs.rss';
  for (const part of ['<script', '<script>', '<script ld+json>{</script>', '<script type="application/ld+json">[[']) await syndication(feed('syndication', index), site({ [index]: rss(`<item><title>A</title><link>${page}</link></item>`), [page]: part.repeat(size / part.length) }).context);
  assert.ok(performance.now() - started < 5000, `${performance.now() - started} ms`);

  const bomb = `<?xml version="1.0"?><!DOCTYPE rss [<!ENTITY a "${'x'.repeat(1000)}"><!ENTITY b "&a;&a;">]><rss><item><guid>1</guid><link>https://a.example/1</link><title>Titel &b;</title><description>${'lang '.repeat(10_000)}</description></item></rss>`;
  const [only] = await syndication(feed('syndication', sfUrl), site({ [sfUrl]: bomb }).context);
  assert.equal(only!.title, 'Titel &b;');
  assert.ok(only!.description.length <= 12_000);
  const crowd = await syndication(feed('syndication', sfUrl), site({ [sfUrl]: rss(Array.from({ length: 6000 }, (_, at) => `<item><title>A</title><link>https://a.example/${at}</link></item>`).join('')) }).context);
  assert.equal(crowd.length, 5000);
});
