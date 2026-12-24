import assert from 'node:assert/strict';
import test from 'node:test';
import type { SearchTrack } from '../src/domain.ts';
import { boardLink, createReader, SourceError, fetchBoard, isoDate, parseBoardUrl, places } from '../src/jobs/boards.ts';
import { openPages } from '../src/jobs/feeds/opened.ts';
import { type Feed, FeedRefused, type FeedReader } from '../src/jobs/feeds/types.ts';
import { collect, type CollectOptions, type Finished } from '../src/jobs/sources.ts';
import { starterCompanies } from '../src/jobs/starter-companies.ts';
import { htmlToText } from '../src/jobs/text.ts';
import { boardProviders, defaultSettings, slugPattern, type BoardProvider, type Company, type JobSettings, type Posting } from '../src/jobs/types.ts';

type Answer = { status?: number; body: unknown } | Error;
/** Fake network: answers by address and records every request. Unknown addresses are 404. */
function network(answer: (url: URL) => Answer | undefined) {
  const urls: string[] = [], inits: (RequestInit | undefined)[] = [];
  const transport = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    urls.push(url.href); inits.push(init);
    init?.signal?.throwIfAborted();
    const found = answer(url) ?? { status: 404, body: 'secret-response-body' };
    if (found instanceof Error) throw found;
    return new Response(typeof found.body === 'string' ? found.body : JSON.stringify(found.body), { status: found.status ?? 200 });
  }) as typeof fetch;
  return { transport, urls, inits };
}
const signal = () => new AbortController().signal;
const board = (provider: BoardProvider, slug: string, answer: (url: URL) => Answer | undefined) => fetchBoard({ provider, slug }, { id: 'c1', name: 'Beispiel GmbH' }, { signal: signal(), fetch: network(answer).transport });
const track = (extra: Partial<SearchTrack> = {}): SearchTrack => ({ id: crypto.randomUUID(), title: 'Data Analyst', titleDe: 'Datenanalyst', keywords: ['SQL', 'Python'], reason: 'Test', evidenceFactIds: [], enabled: true, locations: ['Berlin'], languages: ['English'], employmentTypes: ['Job'], ...extra });
const only = (sources: Partial<JobSettings['sources']>): JobSettings => ({ ...defaultSettings, sources: { arbeitnow: false, himalayas: false, adzuna: false, jooble: false, companies: false, ...sources } });
const company = (id: string, provider: BoardProvider, slug: string, extra: Partial<Company> = {}): Company => ({ id, name: `Firma ${id}`, provider, slug, origin: 'user', enabled: true, ...extra });
const seconds = (daysAgo: number) => Math.floor(Date.now() / 1000) - daysAgo * 86_400;

test('htmlToText keeps the structure and drops markup, scripts and styles', () => {
  assert.equal(htmlToText('<style>p{color:red}</style><h2>Your role</h2>\n<p>Build&nbsp;reports &amp; dashboards<br/>daily</p><ul>\n<li><p>SQL</p></li>\n<li>Python</li></ul><script>alert("x")</script><!-- hidden --><p>Gr&uuml;&szlig;e &#8211; &#x1F600;</p>'),
    'Your role\n\nBuild reports & dashboards\ndaily\n\n- SQL\n- Python\n\nGrüße – 😀');
  assert.equal(htmlToText('Plain text\n\nwith a < b and R&D'), 'Plain text\n\nwith a < b and R&D');
  assert.equal(htmlToText(''), '');
});

test('htmlToText decodes double-encoded markup, also next to real markup', () => {
  assert.equal(htmlToText('&lt;h2&gt;Role&lt;/h2&gt;\n&lt;p&gt;Tools &amp;amp; methods&amp;nbsp;here&lt;/p&gt;'), 'Role\n\nTools & methods here');
  assert.equal(htmlToText('&lt;p class=&quot;x&quot;&gt;One&lt;/p&gt;<p>Two &amp;auml;</p>'), 'One\n\nTwo ä');
  assert.equal(htmlToText('<p>Mail <a target="_blank" rel="nofollow" ---- and we help.</p>').includes('<a'), false);
  assert.equal(htmlToText('<p title="a > b">Text</p><img src="data:image/png;base64,AAAA">'), 'Text');
});

test('htmlToText stays fast on hostile input', () => {
  const started = Date.now();
  for (const part of ['<a ', '<a "', "<a '\"", '<script', '<!--', '&lt;p', '&amp;', '<li>\n', '- \n\n']) htmlToText(part.repeat(60_000));
  assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
});

test('dates become ISO text and invalid dates are left out', () => {
  assert.equal(isoDate(1_798_106_134), new Date(1_798_106_134_000).toISOString());
  assert.equal(isoDate(1_798_106_134_000), new Date(1_798_106_134_000).toISOString());
  assert.equal(isoDate('2026-12-08 08:50:29 UTC'), '2026-12-08T08:50:29.000Z');
  assert.equal(isoDate('2026-12-14T11:07:00-05:00'), '2026-12-14T16:07:00.000Z');
  for (const bad of ['soon', '', '2026-99-99', null, undefined, NaN, 0, {}, '5']) assert.equal(isoDate(bad), undefined);
});

test('places keeps all offices without repeating one', () => {
  assert.equal(places(['Berlin', 'Berlin, Germany', 'Paris, France', 'Berlin', '', undefined]), 'Berlin, Germany; Paris, France');
  assert.equal(places(['Essen', 'Hessen, Germany']), 'Essen; Hessen, Germany');
});

test('places stays fast with thousands of offices', () => {
  const started = Date.now(), joined = places(Array.from({ length: 200_000 }, (_, index) => `Office ${index}, Germany`));
  assert.ok(Date.now() - started < 1000); assert.equal(joined.split('; ').length, 50);
  assert.ok(places(['x'.repeat(100_000)]).length <= 200);
});

test('parseBoardUrl accepts the public career-page forms', () => {
  const cases: [string, BoardProvider, string][] = [
    ['https://boards.greenhouse.io/beispiel', 'greenhouse', 'beispiel'], ['https://job-boards.greenhouse.io/beispiel/jobs/123?x=1', 'greenhouse', 'beispiel'],
    ['https://job-boards.eu.greenhouse.io/beispiel', 'greenhouse', 'beispiel'], ['https://boards.greenhouse.io/embed/job_board?for=beispiel', 'greenhouse', 'beispiel'],
    ['https://boards.greenhouse.io/embed/job_board/js?for=beispiel', 'greenhouse', 'beispiel'], ['https://boards-api.greenhouse.io/v1/boards/beispiel/jobs', 'greenhouse', 'beispiel'],
    ['https://jobs.lever.co/beispiel/0000-11', 'lever', 'beispiel'], ['https://jobs.eu.lever.co/beispiel', 'lever', 'beispiel'], ['https://api.lever.co/v0/postings/beispiel', 'lever', 'beispiel'],
    ['jobs.ashbyhq.com/Beispiel', 'ashby', 'Beispiel'], ['https://beispiel.jobs.personio.de/job/12?language=de', 'personio', 'beispiel'], ['https://beispiel.jobs.personio.com', 'personio', 'beispiel'],
    ['https://careers.smartrecruiters.com/BeispielAG', 'smartrecruiters', 'BeispielAG'], ['https://jobs.smartrecruiters.com/BeispielAG/744-data-analyst', 'smartrecruiters', 'BeispielAG'],
    ['  https://BEISPIEL.recruitee.com/o/data-analyst ', 'recruitee', 'beispiel'],
  ];
  for (const [url, provider, slug] of cases) assert.deepEqual(parseBoardUrl(url), { provider, slug }, url);
  for (const provider of boardProviders) assert.deepEqual(parseBoardUrl(boardLink({ provider, slug: 'beispiel' })), { provider, slug: 'beispiel' });
});

test('parseBoardUrl rejects look-alike hosts and unusable addresses', () => {
  for (const url of [
    'https://boards.greenhouse.io.evil.example/beispiel', 'https://evil.example/boards.greenhouse.io/beispiel', 'https://jobs.lever.co@evil.example/beispiel', 'https://user:pw@jobs.lever.co/beispiel',
    'https://fakejobs.lever.co/beispiel', 'https://jobs-lever.co/beispiel', 'https://beispiel.jobs.personio.de.evil.example', 'https://beispiel.jobs-personio.de', 'https://a.b.recruitee.com', 'https://evilrecruitee.com',
    'https://recruitee.com/beispiel', 'https://www.recruitee.com', 'https://jobs.lever.co:8443/beispiel', 'https://jobs.lever.co', 'https://boards.greenhouse.io/embed/job_board', 'https://jobs.ashbyhq.com/two%20words',
    'https://jobs.lever.co/..%2f..%2fx', 'ftp://jobs.lever.co/beispiel', 'javascript:alert(1)', 'https://www.linkedin.com/company/beispiel', 'https://constructor/x', '', 'not a url',
  ]) assert.equal(parseBoardUrl(url), undefined, url);
});

test('greenhouse: escaped HTML, all offices, first publishing date', async () => {
  const jobs = await board('greenhouse', 'beispiel', (url) => url.href === 'https://boards-api.greenhouse.io/v1/boards/beispiel/jobs?content=true' ? { body: { jobs: [
    { id: 11, title: ' Data Analyst ', absolute_url: 'https://beispiel.example/jobs?gh_jid=11', location: { name: 'London' }, offices: [{ name: 'Berlin', location: 'Berlin, Germany' }, { name: 'Remote hub', location: null }], first_published: '2026-12-14T11:07:00-05:00', updated_at: '2026-12-20T00:00:00Z', content: '&lt;p&gt;SQL &amp;amp; Python&lt;/p&gt;' },
    { id: 12, title: 'Bad link', absolute_url: 'javascript:alert(1)', location: {}, content: '' }, { id: 13, absolute_url: 'https://beispiel.example/13' }, null,
  ] } } : undefined);
  assert.deepEqual(jobs, [{ source: 'greenhouse', sourceId: 'beispiel:11', url: 'https://beispiel.example/jobs?gh_jid=11', title: 'Data Analyst', company: 'Beispiel GmbH', companyId: 'c1', location: 'London; Berlin, Germany; Remote hub', remote: false, description: 'SQL & Python', postedAt: '2026-12-14T16:07:00.000Z' }]);
});

test('lever: joins the text parts and tries the EU host only after a 404', async () => {
  const job = { id: 'a-1', text: 'Working Student Data', hostedUrl: 'https://jobs.eu.lever.co/beispiel/a-1', categories: { location: 'HQ', allLocations: ['HQ', 'Paris'] }, country: 'DE', workplaceType: 'remote', createdAt: 1_798_106_134_000, description: '<div>Intro</div>', lists: [{ text: 'Tasks', content: '<li>SQL</li><li>Reports</li>' }], additional: '<div>Benefits</div>' };
  const eu = network((url) => url.hostname === 'api.eu.lever.co' ? { body: [job] } : undefined);
  const [found] = await fetchBoard({ provider: 'lever', slug: 'beispiel' }, { name: 'Beispiel GmbH' }, { signal: signal(), fetch: eu.transport });
  assert.equal(found!.description, 'Intro\n\nTasks\n\n- SQL\n- Reports\n\nBenefits');
  assert.equal(found!.location, 'HQ, Germany; Paris'); assert.equal(found!.remote, true); assert.equal('companyId' in found!, false);
  assert.deepEqual(eu.urls.map((url) => new URL(url).hostname), ['api.lever.co', 'api.eu.lever.co']);
  const down = network(() => ({ status: 503, body: 'x' }));
  await assert.rejects(fetchBoard({ provider: 'lever', slug: 'beispiel' }, { name: 'B' }, { signal: signal(), fetch: down.transport }), /HTTP 503/);
  assert.equal(down.urls.length, 1);
});

test('ashby: secondary locations, hybrid is not remote, unlisted jobs are left out', async () => {
  const address = (addressCountry: string) => ({ postalAddress: { addressCountry } });
  const jobs = await board('ashby', 'Beispiel', () => ({ body: { jobs: [
    { id: 'x', title: 'ML Engineer', location: 'London', address: address('United Kingdom'), secondaryLocations: [{ location: 'Munich', address: address('Germany') }], isListed: true, isRemote: true, workplaceType: 'Hybrid', publishedAt: '2026-12-21T10:22:51.586+00:00', jobUrl: 'https://jobs.ashbyhq.com/Beispiel/x', descriptionHtml: '<p>Hello</p>' },
    { id: 'y', title: 'Hidden', isListed: false, jobUrl: 'https://jobs.ashbyhq.com/Beispiel/y' },
  ] } }));
  assert.equal(jobs.length, 1); assert.equal(jobs[0]!.location, 'London, United Kingdom; Munich, Germany'); assert.equal(jobs[0]!.remote, false);
});

const personioXml = (descriptions: string) => `<?xml version="1.0"?><workzag-jobs><position><id>7</id><office>Nürnberg</office><additionalOffices><office>Berlin &amp; Remote</office></additionalOffices><name>Junior Data Analyst (m/w/d)</name><jobDescriptions>${descriptions}</jobDescriptions><createdAt>2026-12-03T10:48:46+00:00</createdAt></position></workzag-jobs>`;
test('personio: takes the texts from another language when the default feed has none', async () => {
  const section = (name: string, html: string) => `<jobDescription><name>${name}</name><value>\n<![CDATA[${html}]]>\n</value></jobDescription>`;
  const net = network((url) => url.hostname !== 'beispiel.jobs.personio.de' ? undefined : { body: url.searchParams.get('language') === 'de' ? personioXml(section('Aufgaben &amp; Ziele', '<ul><li>SQL</li></ul></position><id>9</id>') + section('Profil', '<p>Python &amp; R</p>')) : personioXml('') });
  const jobs = await fetchBoard({ provider: 'personio', slug: 'beispiel' }, { name: 'Beispiel GmbH' }, { signal: signal(), fetch: net.transport });
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]!.location, 'Nürnberg; Berlin & Remote'); assert.equal(jobs[0]!.remote, true); assert.equal(jobs[0]!.url, 'https://beispiel.jobs.personio.de/job/7');
  assert.match(jobs[0]!.description, /^Aufgaben & Ziele\n- SQL/); assert.match(jobs[0]!.description, /Profil\nPython & R$/);
  assert.deepEqual(net.urls.map((url) => new URL(url).search), ['', '?language=en', '?language=de']);
  const filled = network(() => ({ body: personioXml(section('Tasks', '<p>SQL</p>')) }));
  await fetchBoard({ provider: 'personio', slug: 'beispiel' }, { name: 'B' }, { signal: signal(), fetch: filled.transport });
  assert.equal(filled.urls.length, 1);
  const dotCom = network((url) => url.hostname.endsWith('.com') ? { body: personioXml(section('Tasks', '<p>SQL</p>')) } : undefined);
  assert.equal((await fetchBoard({ provider: 'personio', slug: 'beispiel' }, { name: 'B' }, { signal: signal(), fetch: dotCom.transport }))[0]!.url, 'https://beispiel.jobs.personio.com/job/7');
  await assert.rejects(board('personio', 'beispiel', () => ({ body: '<html>Login</html>' })), /cannot read/);
});

const smart = (total: number, names: (index: number) => string) => (url: URL): Answer => {
  const id = url.pathname.match(/postings\/(\d+)$/)?.[1];
  if (id) return { body: { postingUrl: `https://jobs.smartrecruiters.com/BeispielAG/${id}`, jobAd: { sections: { jobDescription: { title: 'Tasks', text: '<p>SQL</p>' }, qualifications: { title: 'Profile', text: '<ul><li>Python</li></ul>' }, videos: { urls: [] } } } } };
  const offset = Number(url.searchParams.get('offset'));
  return { body: { totalFound: total, content: Array.from({ length: Math.min(100, total - offset) }, (_, index) => ({ id: String(offset + index), name: names(offset + index), releasedDate: '2026-12-23T11:59:28.129Z', location: { city: 'Berlin', region: '', country: 'de', remote: false, fullLocation: 'Berlin, , Germany' } })) } };
};
test('smartrecruiters: reads all pages, but details only for the closest titles', async () => {
  const net = network(smart(230, (index) => index === 229 ? 'Werkstudent Datenanalyst (m/w/d)' : 'Mechaniker (m/w/d)'));
  const result = await collect({ settings: only({ companies: true }), tracks: [track()], companies: [company('1', 'smartrecruiters', 'BeispielAG')], signal: signal(), fetch: net.transport });
  assert.equal(net.urls.filter((url) => /postings\?/.test(url)).length, 3);
  assert.equal(result.postings.length, 40); assert.equal(result.companies[0]!.openJobs, 230);
  assert.deepEqual({ ...result.postings[0], companyId: undefined }, { source: 'smartrecruiters', sourceId: 'BeispielAG:229', url: 'https://jobs.smartrecruiters.com/BeispielAG/229', title: 'Werkstudent Datenanalyst (m/w/d)', company: 'Firma 1', companyId: undefined, location: 'Berlin, Germany', remote: false, description: 'Tasks\nSQL\n\nProfile\n- Python', postedAt: '2026-12-23T11:59:28.129Z' });
});
test('smartrecruiters: data jobs come before unrelated student jobs, and adverts that never end are skipped', async () => {
  const data = ['Data Analyst', 'Datenanalyst (m/w/d)', 'Werkstudent Datenanalyse', 'Junior Data Analyst'], answer = smart(70, (index) => data[index - 60] ?? (index > 63 ? 'Data Analyst Classic' : 'Werkstudent Autovermietung'));
  const net = network((url) => {
    const found = answer(url) as { body: { content?: { id: string; releasedDate: string }[] } };
    for (const job of found.body.content ?? []) job.releasedDate = new Date(seconds(Number(job.id) > 63 ? 400 : Number(job.id) >= 60 ? 60 : 1) * 1000).toISOString();
    return found;
  });
  const { postings } = await collect({ settings: only({ companies: true }), tracks: [track({ employmentTypes: ['Job', 'Working student'] })], companies: [company('1', 'smartrecruiters', 'BeispielAG')], signal: signal(), fetch: net.transport });
  assert.deepEqual(postings.slice(0, 4).map((entry) => entry.title).sort(), [...data].sort());
  assert.equal(postings.length, 40); assert.ok(!postings.some((entry) => entry.title === 'Data Analyst Classic'));
});
test('smartrecruiters: one failed detail is skipped, an unknown company is an error', async () => {
  const answer = smart(3, () => 'Analyst');
  assert.equal((await board('smartrecruiters', 'BeispielAG', (url) => url.pathname.endsWith('/1') ? { status: 500, body: '' } : answer(url))).length, 2);
  await assert.rejects(board('smartrecruiters', 'Unknown', () => ({ body: { totalFound: 0, content: [] } })), /No open jobs were found/);
  assert.deepEqual(await board('smartrecruiters', 'BeispielAG', (url) => ({ body: { totalFound: url.searchParams.has('country') ? 0 : 4, content: [] } })), []);
});

test('recruitee: description, requirements and every location', async () => {
  const [job] = await board('recruitee', 'beispiel', (url) => url.href === 'https://beispiel.recruitee.com/api/offers/' ? { body: { offers: [
    { id: 5, title: 'Data Scientist', careers_url: 'https://jobs.beispiel.example/o/data', location: 'Utrecht, Netherlands', locations: [{ city: 'Köln', state: 'NRW', country: 'Germany' }], remote: false, status: 'published', published_at: '2026-12-08 09:00:31 UTC', description: '<p>Role</p>', requirements: '<ul><li>SQL</li></ul>' },
    { id: 6, title: 'Draft', careers_url: 'https://jobs.beispiel.example/o/draft', status: 'draft' },
  ] } } : undefined);
  assert.equal(job!.location, 'Utrecht, Netherlands; Köln, NRW, Germany'); assert.equal(job!.description, 'Role\n\n- SQL'); assert.equal(job!.postedAt, '2026-12-08T09:00:31.000Z');
});

test('requests are safe: checked slug, no redirects, time limit, generic user agent, size limit', async () => {
  const net = network(() => ({ body: { jobs: [] } }));
  for (const slug of ['../x', 'a/b', 'evil.example', '', 'x?y']) await assert.rejects(fetchBoard({ provider: 'personio', slug }, { name: 'B' }, { signal: signal(), fetch: net.transport }), /not valid/);
  assert.equal(net.urls.length, 0);
  await fetchBoard({ provider: 'ashby', slug: 'beispiel' }, { name: 'B' }, { signal: signal(), fetch: net.transport });
  assert.equal(net.inits[0]!.redirect, 'error'); assert.ok(net.inits[0]!.signal); assert.equal((net.inits[0]!.headers as Record<string, string>)['user-agent'], 'Karva/1.0');
  let sent = 0;
  const endless = (async () => new Response(new ReadableStream({ pull(controller) { sent++; controller.enqueue(new Uint8Array(1_000_000)); } }))) as unknown as typeof fetch;
  await assert.rejects(fetchBoard({ provider: 'ashby', slug: 'beispiel' }, { name: 'B' }, { signal: signal(), fetch: endless }), /too large/);
  assert.ok(sent < 20);
  await assert.rejects(board('ashby', 'beispiel', () => new Error('connect 10.0.0.1 secret')), (error: Error) => error.message === 'The site could not be reached.');
  await assert.rejects(board('ashby', 'beispiel', () => ({ body: '{"broken' })), /cannot read/);
  await assert.rejects(board('ashby', 'beispiel', () => ({ body: { other: 1 } })), /cannot read/);
});

test('at most five requests run together', async () => {
  let active = 0, peak = 0;
  const slow = (async () => { peak = Math.max(peak, ++active); await new Promise((resolve) => setTimeout(resolve, 5)); active--; return new Response('ok'); }) as unknown as typeof fetch;
  const read = createReader({ signal: signal(), fetch: slow });
  await Promise.all(Array.from({ length: 23 }, (_, index) => read(`https://example.test/${index}`)));
  assert.equal(peak, 5);
});

test('arbeitnow: follows pages until postings are too old', async () => {
  const job = (slug: string, days: number) => ({ slug, company_name: 'Muster AG', title: 'Data Analyst', description: '&lt;p&gt;SQL&lt;/p&gt;', remote: false, url: `https://www.arbeitnow.com/jobs/${slug}`, location: 'Nuremberg', created_at: seconds(days) });
  const net = network((url) => ({ body: { data: [job(`p${url.searchParams.get('page')}`, Number(url.searchParams.get('page')) * 10)], links: { next: 'https://www.arbeitnow.com/next' } } }));
  const { postings, reports } = await collect({ settings: only({ arbeitnow: true }), tracks: [], companies: [], signal: signal(), fetch: net.transport });
  assert.equal(net.urls.length, 3); assert.deepEqual(reports, [{ source: 'arbeitnow', status: 'ok', fetched: 3, kept: 0 }]);
  assert.equal(postings[0]!.description, 'SQL'); assert.equal(postings[0]!.company, 'Muster AG');
  const partly = network((url) => url.searchParams.get('page') === '1' ? { body: { data: [job('a', 1)], links: { next: 'x' } } } : { status: 500, body: '' });
  assert.equal((await collect({ settings: only({ arbeitnow: true }), tracks: [], companies: [], signal: signal(), fetch: partly.transport })).reports[0]!.fetched, 1);
});

test('himalayas: searches Germany with the enabled tracks and removes repeats', async () => {
  const net = network(() => ({ body: { jobs: [
    { title: 'Data Analyst', companyName: 'Muster AG', locationRestrictions: ['Austria', 'Germany'], description: '<p>SQL</p>', pubDate: seconds(2), applicationLink: 'https://himalayas.app/companies/muster/jobs/a?utm_source=api', guid: 'https://himalayas.app/companies/muster/jobs/a' },
    { title: 'Data Engineer', companyName: 'Muster AG', locationRestrictions: [], description: 'x', pubDate: seconds(2), applicationLink: 'https://himalayas.app/b', guid: 'b' },
    { title: 'BI Analyst', companyName: 'Muster AG', locationRestrictions: ['Germany', 'A', 'B', 'C', 'D'], description: 'x', pubDate: seconds(2), applicationLink: 'https://himalayas.app/c', guid: 'c' },
  ] } }));
  const { postings } = await collect({ settings: only({ himalayas: true }), tracks: [track({ employmentTypes: ['Working student'] }), track({ title: 'Disabled track', enabled: false })], companies: [], signal: signal(), fetch: net.transport });
  const asked = net.urls.map((url) => new URL(url));
  assert.deepEqual(asked.map((url) => url.searchParams.get('q')), ['Data Analyst', 'working student', 'SQL', 'Python']);
  assert.ok(asked.every((url) => url.hostname === 'himalayas.app' && url.searchParams.get('country') === 'DE'));
  assert.deepEqual(postings.map((entry) => entry.location), ['Germany; Austria', 'Worldwide, including Germany', 'Germany and 4 other countries']);
  assert.ok(postings.every((entry) => entry.remote));
});

test('adzuna: only runs with keys and never shows them', async () => {
  const keys = { appId: 'id-geheim', appKey: 'key-geheim' }, options = { settings: only({ adzuna: true }), tracks: [track()], companies: [], signal: signal() };
  const none = network(() => undefined);
  assert.deepEqual((await collect({ ...options, fetch: none.transport })).reports, []); assert.equal(none.urls.length, 0);
  const good = network(() => ({ body: { results: [{ id: '9', title: '<strong>Data</strong> Analyst', company: { display_name: 'Muster AG' }, location: { display_name: 'Berlin', area: ['Deutschland', 'Berlin'] }, created: '2026-12-20T08:00:00Z', redirect_url: 'https://www.adzuna.de/land/ad/9', description: 'Wir suchen eine …' }] } }));
  const { postings } = await collect({ ...options, adzuna: keys, fetch: good.transport });
  assert.equal(postings.length, 1); assert.equal(postings[0]!.title, 'Data Analyst'); assert.equal(postings[0]!.location, 'Berlin, Deutschland'); assert.equal(postings[0]!.description, 'Wir suchen eine …');
  const refused = await collect({ ...options, adzuna: keys, fetch: network(() => ({ status: 401, body: 'key-geheim' })).transport });
  assert.equal(refused.reports[0]!.status, 'failed'); assert.match(refused.reports[0]!.error!, /Adzuna did not accept/);
  const broken = await collect({ ...options, adzuna: keys, fetch: network((url) => new Error(url.href)).transport });
  assert.doesNotMatch(JSON.stringify([refused, broken]), /geheim/);
});

test('adzuna: tracks for towns ask for these towns, all others for Germany', async () => {
  const asked = async (...locations: string[][]) => {
    const net = network(() => ({ body: { results: [] } }));
    await collect({ settings: only({ adzuna: true }), tracks: locations.map((entry) => track({ locations: entry })), companies: [], signal: signal(), adzuna: { appId: 'a', appKey: 'b' }, fetch: net.transport });
    return net.urls.map((url) => new URL(url).searchParams);
  };
  const towns = await asked(['Nuremberg, Germany', 'Erlangen'], ['Kirchheim unter Teck']);
  for (const where of ['nürnberg', 'erlangen', 'Kirchheim unter Teck']) assert.ok(towns.some((search) => search.get('what') === 'Data Analyst' && search.get('where') === where && search.get('distance') === '20'), where);
  assert.ok(towns.length <= 8 && towns.some((search) => search.get('what') === 'Datenanalyst'));
  for (const other of ['Germany', 'Remote', 'Bayern']) assert.ok((await asked(['Berlin'], [other])).every((search) => !search.has('where')), other);
});

test('adzuna: every text and every town gets a turn within eight requests', async () => {
  const asked = async (titles: string[], locations: string[], extra: Partial<SearchTrack> = {}) => {
    const net = network(() => ({ body: { results: [] } }));
    await collect({ settings: only({ adzuna: true }), tracks: titles.map((title) => track({ title, titleDe: '', locations, ...extra })), companies: [], signal: signal(), adzuna: { appId: 'a', appKey: 'b' }, fetch: net.transport });
    return net.urls.map((url) => new URL(url).searchParams).map((search) => [search.get('what')!, search.get('where')] as const);
  };
  const titles = ['Data Science', 'Data Engineering', 'Business Intelligence'], cities = ['Berlin', 'Hamburg', 'Leipzig', 'Dresden', 'Bremen', 'Bonn', 'Essen', 'Kiel', 'Mainz'];
  for (let tracks = 1; tracks <= 3; tracks++) for (let towns = 1; towns <= 8; towns++) for (const extra of [{}, { employmentTypes: ['Working student', 'Internship'] as SearchTrack['employmentTypes'] }]) {
    const searches = await asked(titles.slice(0, tracks), cities.slice(0, towns), extra), name = `${tracks} tracks, ${towns} towns`;
    assert.ok(searches.length <= 8 && new Set(searches.map(String)).size === searches.length, name);
    for (const what of [...titles.slice(0, tracks), ...(extra.employmentTypes ? ['Werkstudent Data', 'Praktikum Data'] : [])]) assert.ok(searches.some((search) => search[0] === what), `${name}: ${what}`);
    assert.equal(new Set(searches.map((search) => search[1])).size, towns, name);
  }
  const spread = await asked(titles, cities.slice(0, 4));
  for (const title of titles) assert.ok(spread.filter((search) => search[0] === title).length >= 2, title);
  const many = await asked(titles, cities);
  assert.ok(titles.every((title) => many.some((search) => search[0] === title)) && many.every((search) => search[1] === null));
});

test('jooble: official address, a town or Germany, and the key never leaves the request', async () => {
  const key = '11111111-2222-3333-4444-geheim555555', options = { settings: only({ jooble: true }), companies: [], signal: signal() };
  const none = network(() => undefined);
  assert.deepEqual((await collect({ ...options, tracks: [track()], fetch: none.transport })).reports, []); assert.equal(none.urls.length, 0);
  const good = network(() => ({ body: '{"totalCount":2,"jobs":[{"title":"<b>Data</b> Analyst","location":"Berlin","snippet":"&nbsp;...<b>SQL</b> und Python...","salary":"","source":"muster.example","type":"Vollzeit","link":"https://de.jooble.org/desc/-1234567890123456789?ckey=x","company":"Muster AG","updated":"2026-12-20T00:00:00.0000000","id":-1234567890123456789},{"title":"Bad","link":"javascript:alert(1)","id":2}]}' }));
  const { postings, reports } = await collect({ ...options, tracks: [track()], jooble: key, fetch: good.transport });
  assert.deepEqual(reports, [{ source: 'jooble', status: 'ok', fetched: 1, kept: 0 }]);
  assert.deepEqual([postings[0]!.sourceId, postings[0]!.title, postings[0]!.company, postings[0]!.location, postings[0]!.description], ['-1234567890123456789', 'Data Analyst', 'Muster AG', 'Berlin', '...SQL und Python...']);
  assert.match(postings[0]!.postedAt!, /^2026-12-(19|20)T/);
  assert.ok(good.urls.length <= 8 && good.urls.every((url) => url === `https://de.jooble.org/api/${key}`));
  assert.deepEqual([good.inits[0]!.method, good.inits[0]!.redirect, JSON.parse(String(good.inits[0]!.body))], ['POST', 'error', { keywords: 'Data Analyst', location: 'berlin', radius: '26', page: '1' }]);
  const wide = network(() => ({ body: { jobs: [] } }));
  await collect({ ...options, tracks: [track({ locations: ['Germany'] })], jooble: key, fetch: wide.transport });
  assert.ok(wide.inits.every((init) => JSON.parse(String(init!.body)).location === 'Deutschland'));
  for (const [answer, text] of [[{ status: 403, body: key }, /did not accept the key/], [{ status: 429, body: key }, /limit for today/], [{ status: 404, body: key }, /404/], [new Error(`failed https://de.jooble.org/api/${key}`), /could not be reached/], [{ body: key }, /cannot read/]] as [Answer, RegExp][]) {
    const net = network(() => answer), failed = await collect({ ...options, tracks: [track()], jooble: key, fetch: net.transport });
    assert.match(failed.reports[0]!.error!, text); assert.equal(net.urls.length, 1); assert.doesNotMatch(JSON.stringify(failed), /geheim/);
  }
  // A limit reached half-way keeps what was found.
  let count = 0;
  const partly = await collect({ ...options, tracks: [track()], jooble: key, fetch: network(() => ++count > 1 ? { status: 429, body: '' } : { body: { jobs: [{ id: 1, title: 'Data Analyst', link: 'https://de.jooble.org/jdp/7', location: 'Berlin' }] } }).transport });
  assert.deepEqual([partly.reports[0]!.status, partly.postings.length, count], ['ok', 1, 2]);
});

const feed = (id: string, extra: Partial<Feed> = {}): Feed => ({ id, name: `Werk ${id}`, kind: 'successfactors', group: 'company', url: `https://${id}.example.org/feed`, every: 12, ...extra });
const site = (id: string, extra: Partial<Company> = {}): Company => ({ id: `c-${id}`, name: `Werk ${id}`, provider: 'feed', slug: id, origin: 'starter', enabled: true, ...extra });
const job = (sourceId: string, extra: Partial<Posting> = {}): Posting => ({ source: 'feed', sourceId, url: `https://jobs.example.org/${sourceId}`, title: 'Data Analyst', company: '', location: 'Berlin', remote: false, description: 'SQL', ...extra });
/** Reads fake feeds; `asked` lists the feeds in the order they were opened. */
async function read(list: Feed[], companies: Company[], answer: FeedReader, extra: Partial<CollectOptions> = {}) {
  const asked: string[] = [], reader: FeedReader = (entry, context) => { asked.push(entry.id); return answer(entry, context); };
  const result = await collect({ settings: only({ companies: true }), tracks: [track()], companies, signal: signal(), fetch: network(() => undefined).transport, feeds: { list, readers: { successfactors: reader, jobposting: reader, germantechjobs: reader } }, ...extra });
  return { ...result, asked };
}

test('career sites: jobs belong to their company, platforms do not, and each group has one report', async () => {
  const list = [feed('a'), feed('b'), feed('uni', { group: 'research' }), feed('portal', { group: 'platform', kind: 'germantechjobs' })];
  const { postings, reports, companies, unread, left } = await read(list, [...list.map((entry) => site(entry.id)), site('gone')], async (entry) => entry.id === 'b' ? Promise.reject(new Error('secret https://b.example.org')) : [job('1'), job('1'), job(`${entry.id}:2`, { company: 'Tochter GmbH' })]);
  assert.deepEqual(reports, [
    { source: 'Career sites of companies', status: 'ok', fetched: 2, kept: 0, error: 'Could not read the career page of Werk b.' }, { source: 'Universities and research', status: 'ok', fetched: 2, kept: 0 }, { source: 'Job platforms', status: 'ok', fetched: 2, kept: 0 },
  ].sort((x, y) => reports.findIndex((entry) => entry.source === x.source) - reports.findIndex((entry) => entry.source === y.source)));
  assert.deepEqual(postings.filter((entry) => entry.source === 'Werk a').map((entry) => [entry.sourceId, entry.company, entry.companyId]), [['a:1', 'Werk a', 'c-a'], ['a:2', 'Tochter GmbH', 'c-a']]);
  assert.deepEqual(postings.filter((entry) => entry.source === 'Werk portal').map((entry) => [entry.company, 'companyId' in entry]), [['', false], ['Tochter GmbH', false]]);
  assert.deepEqual([companies[0]!.openJobs, companies[1]!.error, companies[4], left], [2, 'The site sent an answer that Karva cannot read.', site('gone'), 0]);
  assert.deepEqual([...unread], ['c-b', 'c-gone']);
  assert.doesNotMatch(JSON.stringify([reports, companies]), /secret/);
});

test('career sites are left alone until their time has come', async () => {
  const now = new Date('2026-12-24T12:00:00Z'), ago = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString(), list = ['new', 'fresh', 'due', 'failed', 'paused', 'over', 'off'].map((id) => feed(id));
  const first = await read([feed('new')], [site('new')], async () => [], { now }), checkedFor = first.companies[0]!.checkedFor!;
  assert.deepEqual([first.companies[0]!.checkedAt, checkedFor.length], [now.toISOString(), 16]);
  const companies = [site('new'), site('fresh', { checkedAt: ago(11), checkedFor }), site('due', { checkedAt: ago(12), checkedFor }), site('failed', { checkedAt: ago(2), checkedFor, error: 'x', retry: true }), site('paused', { checkedAt: ago(20), checkedFor, error: 'x', pausedUntil: ago(-4) }), site('over', { checkedAt: ago(25), checkedFor, error: 'x', pausedUntil: ago(1) }), site('off', { enabled: false })];
  const { asked, unread, reports } = await read(list, companies, async () => [], { now });
  assert.deepEqual(asked, ['new', 'over', 'due', 'failed']);
  assert.deepEqual([...unread], ['c-fresh', 'c-paused']); assert.equal(reports.length, 1);
  // Only a problem that passes by itself is tried again sooner.
  const failing = async (error: Error) => (await read([feed('new')], [site('new')], async () => { throw error; }, { now })).companies[0]!, later = (company: Company, hours: number) => read([feed('new')], [company], async () => [], { now: new Date(now.getTime() + hours * 3_600_000) });
  for (const [error, soon] of [[new SourceError('The site could not be reached.'), true], [new SourceError('The site took too long to answer.'), true], [new SourceError('HTTP 503', 503), true], [new SourceError('Gone', 404), false], [new SourceError('The answer was too large to read.'), false], [new Error('secret'), false]] as const) {
    const company = await failing(error);
    assert.deepEqual([company.retry === true, (await later(company, 1)).asked.length, (await later(company, 12)).asked.length], [soon, Number(soon), 1], error.message);
  }
  assert.equal((await later(await failing(new SourceError('HTTP 503', 503)), 1)).companies[0]!.retry, undefined);
  // Nothing due: no request, no report. New tracks do not make a site due earlier, but the user learns that it follows.
  assert.deepEqual((await read(list, companies.slice(1, 2), async () => [], { now })).reports, []);
  const changed = { now, tracks: [track({ title: 'Data Engineer' })] };
  const waits = await read(list, companies.slice(1, 5), async () => [], changed);
  assert.deepEqual([waits.asked, waits.later], [['due', 'failed'], 1]);
  assert.equal((await read(list, companies.slice(1, 2), async () => [], { now })).later, 0);
});

test('a site that refuses is paused for a day', async () => {
  const now = new Date('2026-12-24T12:00:00Z'), { companies, reports } = await read([feed('a')], [site('a', { openJobs: 5 })], async () => { throw new FeedRefused('no'); }, { now });
  assert.deepEqual([companies[0]!.pausedUntil, companies[0]!.openJobs, reports[0]!.status], ['2026-12-25T12:00:00.000Z', 5, 'failed']); assert.match(companies[0]!.error!, /refused/);
  const after = await read([feed('a')], companies, async () => [job('1')], { now: new Date('2026-12-25T12:00:01Z') });
  assert.deepEqual([after.companies[0]!.pausedUntil, after.companies[0]!.error, after.companies[0]!.openJobs], [undefined, undefined, 1]);
});

test('a refused job page keeps what was read and still gives the whole site a day of rest', async () => {
  const now = new Date('2026-12-24T12:00:00Z'), list = ['a', 'b'].map((id) => feed(id, { kind: 'jobposting', server: 'bite' }));
  const first = await read(list, list.map((entry) => site(entry.id)), async (_, context) => { context.refused?.(); return [job('1')]; }, { now });
  assert.deepEqual([first.asked, first.postings.length, first.companies.map((company) => company.pausedUntil), first.companies[0]!.partial, first.reports[0]!.kept], [['a'], 1, ['2026-12-25T12:00:00.000Z', '2026-12-25T12:00:00.000Z'], true, 0]);
  assert.deepEqual((await read(list, first.companies, async () => [], { now: new Date('2026-12-25T11:00:00Z') })).asked, []);
  const after = await read(list, first.companies, async () => [job('1')], { now: new Date('2026-12-25T12:00:01Z') });
  assert.deepEqual([after.asked, after.companies.map((company) => company.pausedUntil ?? company.partial)], [['a', 'b'], [undefined, undefined]]);
});

test('career sites get search words and a title check from the tracks', async () => {
  const seen: unknown[] = [];
  await read([feed('a')], [site('a')], async (_, context) => { seen.push(context.queries, context.wants('Werkstudent Data Analytics'), context.wants('Koch')); return []; }, { tracks: [track({ employmentTypes: ['Working student'] })] });
  assert.deepEqual([(seen[0] as string[]).slice(0, 2), Number(seen[1]) > 1, seen[2]], [['Werkstudent Data', 'Werkstudent'], true, 0]); assert.ok((seen[0] as string[]).includes('Data Analyst'));
  // Sites that show only their newest hits get narrow words first, from every track in turn.
  seen.length = 0;
  await read([feed('a')], [site('a')], async (_, context) => { seen.push(...context.queries); return []; }, { tracks: [track({ employmentTypes: ['Working student', 'Internship'] }), track({ title: 'AI Engineer (LLM)', titleDe: '', keywords: ['LLM'], employmentTypes: ['Job', 'Internship'] })] });
  assert.deepEqual(seen.slice(0, 6), ['Werkstudent Data', 'AI Engineer', 'Praktikum Data', 'Praktikum KI', 'Werkstudent', 'Praktikum']);
});

test('sites on one server share one line, and a refusal there counts for all of them', async () => {
  let active = 0, peak = 0;
  const list = ['a', 'b', 'c'].map((id) => feed(id, { kind: 'jobposting', server: 'bite' })), companies = list.map((entry) => site(entry.id));
  const slow = (answer: FeedReader): FeedReader => async (...args) => { peak = Math.max(peak, ++active); await new Promise((resolve) => setTimeout(resolve, 5)); active--; return answer(...args); };
  assert.equal((await read(list, companies, slow(async () => []))).asked.length, 3); assert.equal(peak, 1);
  await read(list.map((entry) => ({ ...entry, server: undefined })), companies, slow(async () => [])); assert.equal(peak, 3);
  const { asked, companies: after } = await read([...list, feed('own', { kind: 'jobposting' })], [...companies, site('own')], async (entry) => { if (entry.id === 'b') throw new FeedRefused('no'); return []; });
  assert.deepEqual([asked.sort(), after.map((company) => !!company.pausedUntil)], [['a', 'b', 'own'], [false, true, true, false]]);
});

test('a reading with pages left to open is not the whole list', async () => {
  const list = [feed('big', { kind: 'jobposting' }), feed('dates'), feed('hits', { kind: 'jobposting', partial: true }), feed('small', { kind: 'jobposting' })], finished: Finished = new Map();
  const answer: FeedReader = async ({ id }, context) => { context.waiting?.(id === 'hits' || id === 'small' ? 0 : 141); return [job('1')]; };
  const first = await read(list, list.map((entry) => site(entry.id, { partial: true })), answer, { finished });
  assert.deepEqual([first.companies.map((company) => company.partial === true), first.waiting, [...first.unread]], [[true, false, true, false], [{ name: 'Werk big', pages: 141 }], ['c-big', 'c-hits']]);
  const again = await read(list, list.map((entry) => site(entry.id)), answer, { finished });
  assert.deepEqual([again.asked, again.waiting], [[], first.waiting]);
});

test('openPages says how many fitting pages it leaves for later', async () => {
  const counts: number[] = [], pages = Array.from({ length: 6 }, (_, index) => ({ url: `https://a.example.org/${index}`, version: '', fit: index ? index : 0, open: async () => { if (index === 5) throw new SourceError('Gone', 404); return { posting: job(String(index)) }; } }));
  const context = { signal: signal(), now: new Date(), read: async () => '', cache: { get: () => undefined, set: () => {} }, wants: () => 1, queries: [], waiting: (count: number) => { counts.push(count); } };
  await openPages(feed('a'), context, pages, 2);
  assert.equal(counts.at(-1), 3);
});

test('sites with one system are read one by one; what does not fit into the time stays first in line', async () => {
  let active = 0, peak = 0;
  const list = Array.from({ length: 4 }, (_, index) => feed(`s${index}`)), companies = list.map((entry, index) => site(entry.id, index ? { checkedAt: `2026-01-0${index}T00:00:00Z` } : {}));
  const slow: FeedReader = async () => { peak = Math.max(peak, ++active); await new Promise((resolve) => setTimeout(resolve, 5)); active--; return []; };
  assert.deepEqual((await read(list, companies, slow)).asked, ['s0', 's1', 's2', 's3']); assert.equal(peak, 1);
  const finished: Finished = new Map(), stuck: FeedReader = (entry) => entry.id === 's0' ? Promise.resolve([job('1')]) : new Promise(() => {});
  const { asked, left, companies: after, postings } = await read(list, companies, stuck, { feedBudget: 40, finished });
  assert.deepEqual([asked, left, after.slice(1), postings.length], [['s0', 's1'], 3, companies.slice(1), 1]);
  // A later search uses the finished reading instead of asking again.
  assert.deepEqual((await read(list.slice(0, 1), companies.slice(0, 1), stuck, { finished })).asked, []);
  const controller = new AbortController(), running = read(list, companies, () => new Promise(() => {}), { signal: controller.signal });
  setTimeout(() => controller.abort(new Error('Stopped by the user')), 10);
  await assert.rejects(running, /Stopped by the user/);
});

test('one failed source or company never stops the others', async () => {
  const net = network((url) => url.hostname === 'api.ashbyhq.com' && url.pathname.endsWith('/gut') ? { body: { jobs: [{ id: '1', title: 'Data Analyst', location: 'Berlin', jobUrl: 'https://jobs.ashbyhq.com/gut/1' }] } } : url.hostname === 'www.arbeitnow.com' ? new Error('offline') : undefined);
  const before = [company('1', 'ashby', 'gut', { error: 'Old problem' }), company('2', 'ashby', 'weg', { openJobs: 4 }), company('3', 'recruitee', 'aus', { enabled: false }), company('4', 'greenhouse', 'weg')];
  const result = await collect({ settings: only({ arbeitnow: true, companies: true }), tracks: [], companies: before, signal: signal(), fetch: net.transport });
  assert.deepEqual(result.reports.map((report) => [report.source, report.status, report.fetched]), [['arbeitnow', 'failed', 0], ['ashby', 'ok', 1], ['greenhouse', 'failed', 0]]);
  assert.equal(result.reports[1]!.error, 'Could not read the career page of Firma 2.');
  assert.deepEqual(result.companies.map(({ id, openJobs, error }) => [id, openJobs, error]), [['1', 1, undefined], ['2', 4, 'There is no job feed at this address.'], ['3', undefined, undefined], ['4', undefined, 'There is no job feed at this address.']]);
  assert.ok(result.companies[0]!.checkedAt); assert.equal(result.companies[2], before[2]); assert.equal(before[0]!.error, 'Old problem');
  assert.equal(result.postings[0]!.companyId, '1');
  assert.doesNotMatch(JSON.stringify(result), /secret-response-body/);
});

test('an abort ends the whole search', async () => {
  const controller = new AbortController();
  const hanging = ((_: unknown, init?: RequestInit) => new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)))) as unknown as typeof fetch;
  const running = collect({ settings: only({ arbeitnow: true, companies: true }), tracks: [], companies: Array.from({ length: 9 }, (_, index) => company(String(index), 'ashby', `firma${index}`)), signal: controller.signal, fetch: hanging });
  setTimeout(() => controller.abort(new Error('Stopped by the user')), 10);
  await assert.rejects(running, /Stopped by the user/);
});

test('descriptions are capped', async () => {
  const [job] = await board('ashby', 'beispiel', () => ({ body: { jobs: [{ id: '1', title: 'Analyst', location: 'Berlin', jobUrl: 'https://jobs.ashbyhq.com/b/1', descriptionHtml: `<p>${'😀'.repeat(9000)}</p>` }] } }));
  assert.ok(job!.description.length <= 12_000); assert.doesNotThrow(() => encodeURIComponent(job!.description));
});

test('the starter list is valid and has no repeats', () => {
  assert.ok(starterCompanies.length >= 35);
  for (const entry of starterCompanies) { assert.match(entry.slug, slugPattern); assert.ok(boardProviders.includes(entry.provider)); assert.ok(!entry.group || ['company', 'research', 'health'].includes(entry.group)); assert.deepEqual(parseBoardUrl(boardLink(entry))?.slug, entry.provider === 'personio' || entry.provider === 'recruitee' ? entry.slug.toLowerCase() : entry.slug); }
  assert.equal(new Set(starterCompanies.map((entry) => `${entry.provider}:${entry.slug.toLowerCase()}`)).size, starterCompanies.length);
  assert.equal(new Set(starterCompanies.map((entry) => entry.name)).size, starterCompanies.length);
});
