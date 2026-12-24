import { dvinci, successfactors, syndication, teamtailor } from './documents.ts';
import { bmw, eightfold, germantechjobs, jobposting, phenom } from './pages.ts';
import type { Feed, FeedGroup, FeedKind, FeedReader } from './types.ts';

/*
 * Checked on 24 December 2026: robots.txt allows every address used here, and no terms that were found forbid private automatic reading.
 * Left out for that reason: Bundesagentur für Arbeit, EURES, Indeed, StepStone, XING, WeAreDevelopers, SAP, Siemens, Siemens Energy, Siemens Healthineers,
 * Absolventa, Stellenwerk, academics.de, Workday sites, DKFZ, Klinikum rechts der Isar and Klinikum Nürnberg. Check both again before adding a site.
 */
const successFactors = (id: string, name: string, host: string, group: FeedGroup = 'company', options?: Feed['options']): Feed => ({ id, name, kind: 'successfactors', group, url: `https://${host}/googlefeed.xml`, every: 12, ...(options ? { options } : {}) });
/** Their addresses hold no titles, so every new job is opened once. All these hosts lead to one server. */
const bite = (id: string, name: string, host: string): Feed => ({ id, name, kind: 'jobposting', group: 'research', url: `https://${host}/sitemap.xml.gz`, every: 12, server: 'bite', options: { path: '/jobposting/', country: 'Germany' } });
const teamTailor = (id: string, name: string, host: string, group: FeedGroup = 'company'): Feed => ({ id, name, kind: 'teamtailor', group, url: `https://${host}/jobs.rss`, every: 6 });
/** The address of each job contains its title. */
const titled = (id: string, name: string, url: string, path: string, group: FeedGroup = 'company', every = 6, options: Feed['options'] = {}): Feed => ({ id, name, kind: 'jobposting', group, url, every, options: { path, titles: 'address', ...options } });
const dVinci = (id: string, name: string, host: string, group: FeedGroup): Feed => ({ id, name, kind: 'dvinci', group, url: `https://${host}/jobPublication/list.json`, every: 12, options: { country: 'Germany' } });
const daily = { lastmod: 'ignore' }, german = { country: 'Germany' };
/** Their job links always redirect, so opening a page for its date is useless. */
const dateless = { dates: 'none' };

export const feeds: Feed[] = [
  successFactors('volkswagen', 'Volkswagen Group (incl. CARIAD)', 'jobs.volkswagen-group.com'),
  successFactors('knorr-bremse', 'Knorr-Bremse', 'careers.knorr-bremse.com'),
  successFactors('schaeffler', 'Schaeffler', 'jobs.schaeffler.com'),
  successFactors('voith', 'Voith', 'jobs.voith.com', 'company', dateless),
  successFactors('giesecke-devrient', 'Giesecke+Devrient', 'careers.gi-de.com'),
  successFactors('man', 'MAN Truck & Bus', 'jobs.man.eu', 'company', dateless),
  successFactors('basf', 'BASF', 'basf.jobs', 'company', dateless),
  successFactors('uniper', 'Uniper', 'jobs.uniper.energy'),
  successFactors('rwe', 'RWE', 'jobs.rwe.com'),
  successFactors('dz-bank', 'DZ BANK', 'jobs.dzbank.de'),
  { id: 'infineon', name: 'Infineon', kind: 'eightfold', group: 'company', url: 'https://jobs.infineon.com/api/pcsx/search?domain=infineon.com&location=Germany&sort_by=timestamp', every: 6, partial: true },
  { id: 'vodafone', name: 'Vodafone', kind: 'eightfold', group: 'company', url: 'https://jobs.vodafone.com/api/pcsx/search?domain=vodafone.com&location=Germany&sort_by=timestamp', every: 6, partial: true },
  { id: 'bmw', name: 'BMW Group', kind: 'bmw', group: 'company', url: 'https://www.bmwgroup.jobs/de/de/_jcr_content/main/layoutcontainer/jobfinder30_copy.jobfinder_table.content.html', every: 6, partial: true },
  { id: 'allianz', name: 'Allianz', kind: 'phenom', group: 'company', url: 'https://careers.allianz.com/de/de/search-results', every: 6, partial: true, options: { most: '400', id: 'jobId' } },
  { id: 'enbw', name: 'EnBW', kind: 'phenom', group: 'company', url: 'https://careers.enbw.com/de/de/search-results', every: 6, partial: true, options: { most: '120' } },
  titled('mercedes-benz', 'Mercedes-Benz', 'https://jobs.mercedes-benz.com/de-sitemap.xml', '/de/', 'company', 6, daily),
  titled('deutsche-boerse', 'Deutsche Börse', 'https://careers.deutsche-boerse.com/sitemap-jobs.xml', '/jobs/', 'company', 6, daily),
  titled('munich-re', 'Munich Re and ERGO', 'https://careers.munichre.com/en/sitemap.xml', '/en/job/', 'company', 12, { ...daily, place: 'address' }),
  titled('schwarz-group', 'Schwarz Group', 'https://jobs.schwarz/sitemap/jobs.xml', '/jobsearch/', 'company', 6, { ...daily, ...german, company: 'site', town: 'Standort: ' }),
  titled('lidl', 'Lidl', 'https://jobs.lidl.de/sitemap-jobs.xml', '/jobs/', 'company', 12, german),
  titled('heraeus', 'Heraeus', 'https://jobs.heraeus.com/en/sitemap.xml', '/en/job/', 'company', 6, { ...daily, company: 'site', place: 'address' }),
  dVinci('generali', 'Generali Deutschland', 'generali-gruppe.dvinci-hr.com', 'company'),
  teamTailor('elunic', 'elunic', 'jobs.elunic.com'),
  teamTailor('coac', 'coac', 'coacgmbh-1728891424.teamtailor.com'),
  teamTailor('buena', 'Buena', 'joinbuena.teamtailor.com'),

  successFactors('fraunhofer', 'Fraunhofer-Gesellschaft', 'jobs.fraunhofer.de', 'research'),
  successFactors('dlr', 'German Aerospace Center (DLR)', 'jobs.dlr.de', 'research', { ...german, ...dateless }),
  dVinci('kit', 'Karlsruhe Institute of Technology (KIT)', 'jobs.pse.kit.edu', 'research'),
  bite('juelich', 'Forschungszentrum Jülich', 'recruiting.fz-juelich.de'),
  { id: 'max-planck', name: 'Max Planck Society', kind: 'syndication', group: 'research', url: 'https://www.mpg.de/feeds/jobs.rss', every: 12, options: german },
  { id: 'dfki', name: 'DFKI', kind: 'syndication', group: 'research', url: 'https://jobs.dfki.de/utf8/ic_job_feeds.feed_engine?p_web_site_id=6635&p_published_to=WWW&p_language=DEFAULT&p_direct=Y&p_format=MOBILE&p_include_exclude_from_list=N', every: 12, options: german },
  titled('tum', 'Technical University of Munich', 'https://jobs.tum.de/sitemap.xml', '/stellen/', 'research', 12, german),
  { id: 'tu-berlin', name: 'TU Berlin', kind: 'syndication', group: 'research', url: 'https://www.jobs.tu-berlin.de/stellenausschreibungen.atom', every: 12, options: { location: 'Berlin', ...german } },
  bite('utn', 'University of Technology Nuremberg', 'jobs.utn.de'),
  bite('hs-ansbach', 'Ansbach University of Applied Sciences', 'jobs.hs-ansbach.de'),
  bite('uni-bochum', 'Ruhr University Bochum', 'jobs.ruhr-uni-bochum.de'),
  bite('uni-jena', 'University of Jena', 'jobs.uni-jena.de'),
  bite('uni-kiel', 'Kiel University', 'jobs.uni-kiel.de'),
  bite('tu-chemnitz', 'TU Chemnitz', 'jobs.tu-chemnitz.de'),
  bite('uni-hamburg', 'University of Hamburg', 'stellen.uni-hamburg.de'),

  titled('uk-erlangen', 'Universitätsklinikum Erlangen', 'https://www.karriere.uk-erlangen.de/bewerbung/stellenangebote/', '/job/', 'health', 12, { list: 'links', location: 'Erlangen', ...german }),
  { ...bite('helmholtz-munich', 'Helmholtz Munich', 'jobs.helmholtz-muenchen.de'), group: 'health' },
  dVinci('dzne', 'German Center for Neurodegenerative Diseases (DZNE)', 'jobs.dzne.de', 'health'),
  titled('fresenius', 'Fresenius', 'https://karriere.fresenius.de/de-DE/sitemap.xml', '/job-detail/', 'health', 12, german),
  teamTailor('eterno', 'ETERNO', 'careers.eterno.group', 'health'),
  teamTailor('doktor-de', 'Doktor.de', 'doktorde.teamtailor.com', 'health'),
  teamTailor('aignostics', 'Aignostics', 'aignostics.teamtailor.com', 'health'),

  titled('connecticum', 'connecticum', 'https://www.connecticum.de/sitemap_jobs.xml', '/jobs/', 'platform'),
  { id: 'germantechjobs', name: 'GermanTechJobs', kind: 'germantechjobs', group: 'platform', url: 'https://germantechjobs.de/rss', every: 6 },
];

const byId = new Map(feeds.map((feed) => [feed.id, feed]));
export const feedById = (id: string): Feed | undefined => byId.get(id);
const readers: Record<FeedKind, FeedReader> = { successfactors, dvinci, teamtailor, syndication, jobposting, eightfold, bmw, phenom, germantechjobs };
/** Every request of a site says which server it goes to, so all hosts of that server wait in one queue. */
const onServer = (reader: FeedReader): FeedReader => (feed, context) => reader(feed, feed.server ? { ...context, read: (url, options) => context.read(url, { ...options, server: feed.server }) } : context);
export const feedReaders = Object.fromEntries(Object.entries(readers).map(([kind, reader]) => [kind, onServer(reader)])) as typeof readers;
