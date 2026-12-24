import type { SearchTrack } from '../domain.ts';
import { trackNames } from '../facts.ts';
import type { Posting } from './types.ts';

// ---- Text --------------------------------------------------------------------------------------------------------

const fold = (text: string) => text.normalize('NFC').toLowerCase()
  .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
  .normalize('NFKD').replace(/[\u0300-\u036f\u00ad]/g, '').replace(/[^a-z0-9+#]+/g, ' ').trim();

const gender = '(?:m|w|f|d|x|i|t|a|gn|div(?:ers|erse)?\\.?|any|other)\\*?';
const genderOnly = new RegExp(`^${gender}$`), genderWords = /^(?:gn|\*|(?:all|alle|any) (?:genders?|geschlechter))$/;
const isGender = (text: string) => genderWords.test(text) || text.split(/[\s/|,:*+-]+/).filter(Boolean).every((part, _, { length }) => length > 1 && genderOnly.test(part));
const genderTags = [new RegExp(`(?<![\\p{L}\\d])${gender}(?:\\s?[/|]\\s?${gender}){2,}(?![\\p{L}\\d])`, 'giu'), /\b(?:all genders|alle geschlechter)\b/gi];
/**
 * "Analyst:in", "Analyst*in", "Analyst/-in" and "Analyst(in)" all become "Analyst"; "(m/w/d)" and its variants disappear.
 * Titles are untrusted: a bracket is matched with a length limit and read in code, because one pattern for its content takes exponential time.
 */
const plainGender = (text: string) => genderTags.reduce((value, tag) => value.replace(tag, ' '), text.replace(/[([]([^()[\]]{1,40})[)\]]/g, (whole, inner: string) => isGender(inner.trim().toLowerCase()) ? ' ' : whole))
  .replace(/(?<=\p{L}{3})(?:[:*_]|\/-?|\(-?)in(?:nen)?\)?(?!\p{L})/giu, '').replace(/(?<=\p{L}{3})[:*_][rn](?!\p{L})/giu, '');

// Different wordings of one idea become one word, so an English track also finds German postings.
const phrases: [RegExp, string][] = [
  [/\bmachine learning\b|\bmaschinelle[snm]? lernens?\b/g, 'ml'], [/\bdeep learning\b/g, 'deeplearning'],
  [/\bkue?nstliche[rn]? intelligenz\b|\bartificial intelligence\b/g, 'ai'], [/\bgen ?ai\b/g, 'generative ai'],
  [/\bpower bi\b/g, 'powerbi'], [/\bbusiness intelligence\b/g, 'bi'], [/\bnatural language processing\b/g, 'nlp'],
  [/\blarge language models?\b|\bllms\b/g, 'llm'], [/\bcomputer vision\b/g, 'computervision'],
  [/\bcomputer science\b|\binformatik\b/g, 'informatik'], [/\br d\b|\bresearch and development\b|\bforschung und entwicklung\b/g, 'rnd'],
  // These contain "data" but are different professions.
  [/\bdata cent(?:er|re)s?\b/g, 'datacenter'], [/\bdata entry\b|\bdateneingabe\b|\bdatenerfassung\b/g, 'dataentry'],
  [/\bdata (?:protection|privacy)\b|\bdatenschutz\w*/g, 'dataprivacy'], [/\bdatenbank(?:en)?\b/g, 'database'],
];
const words: [RegExp, string][] = [
  [/^daten$/, 'data'], [/^analy/, 'analysis'], [/^(?:scien(?:ce|tist)s?|wissenschaft(?:en|ler)?)$/, 'science'],
  [/^(?:engineer(?:s|ing)?|ingenieur(?:e|wesen)?|developers?|entwickler)$/, 'engineer'], [/^ki$/, 'ai'],
  [/^(?:statisti[ck]s?|statistical|statistische?[nrs]?)$/, 'statistics'], [/^(?:research(?:ers?)?|forschungs?|forscher)$/, 'research'],
  [/^(?:visuali[sz]ation|visualisierung)s?$/, 'visualization'], [/^(?:model{1,2}ing|modellierung)$/, 'modeling'],
  [/^(?:automation|automatisierung)$/, 'automation'], [/^(?:consult(?:ants?|ing)|berater|beratung)$/, 'consulting'],
  [/^manage(?:rs?|rin|ment)$/, 'management'], [/^proje[ck]te?s?$/, 'project'], [/^produ[ck]te?s?$/, 'product'],
];
const canonical = (word: string) => words.find(([pattern]) => pattern.test(word))?.[1] ?? (word.length > 4 && /[^siu]s$/.test(word) ? word.slice(0, -1) : word);
const compound = /^([a-z]{2,}?)(analyst|analyse|analytiker|entwickler|entwicklung|ingenieur|wissenschaft(?:ler)?|manager|management)(?:in|innen|en|n|s)?$/;
const wordCache = new Map<string, string[]>();
function splitWord(word: string) {
  let parts = wordCache.get(word);
  if (!parts) {
    const match = word.match(compound) ?? word.match(/^(daten)([a-z]{4,})$/);
    parts = match ? [canonical(match[1]), match[2] === 'entwicklung' ? 'engineer' : canonical(match[2])] : [canonical(word)];
    if (wordCache.size > 50_000) wordCache.clear();
    wordCache.set(word, parts);
  }
  return parts;
}
const tokens = (text: string) => phrases.reduce((value, [pattern, word]) => value.replace(pattern, word), fold(plainGender(text))).split(' ').filter(Boolean).flatMap(splitWord);

// ---- Places ------------------------------------------------------------------------------------------------------

// First name is the canonical one, further names are aliases. Not complete: feeds that only cover Germany keep unknown places.
const statePlaces: Record<string, string> = {
  'berlin': 'berlin',
  'hamburg': 'hamburg',
  'bremen': 'bremen, bremerhaven',
  'bayern|bavaria|by': 'muenchen|munich|munchen, nuernberg|nuremberg|nurnberg, augsburg, regensburg, ingolstadt, wuerzburg|wurzburg, fuerth|furth, furth im wald, erlangen, bamberg, bayreuth, landshut, passau, rosenheim, kempten, aschaffenburg, schweinfurt, neu ulm, hof, coburg, garching, unterfoehring, ismaning, ottobrunn, taufkirchen, oberpfaffenhofen, herzogenaurach, freising, unterschleissheim, amberg, ansbach, dachau, weiden, straubing, deggendorf, memmingen, friedrichshafen am see',
  'baden wuerttemberg|baden wurttemberg|bw': 'stuttgart, karlsruhe, mannheim, freiburg|freiburg im breisgau, heidelberg, ulm, heilbronn, pforzheim, reutlingen, tuebingen|tubingen, esslingen, ludwigsburg, konstanz|constance, friedrichshafen, walldorf, sindelfingen, boeblingen|boblingen, aalen, offenburg, baden baden, ravensburg, villingen schwenningen, goeppingen, leonberg, weinheim, loerrach, singen, tuttlingen, sankt leon rot|st leon rot, bruchsal, biberach, oberkochen, weingarten, renningen, waiblingen',
  'hessen|hesse|he': 'frankfurt|frankfurt am main, wiesbaden, darmstadt, kassel, offenbach, hanau, giessen, marburg, fulda, eschborn, bad homburg, ruesselsheim, wetzlar, langen, neu isenburg, oberursel, kronberg, bensheim, moerfelden walldorf|morfelden walldorf',
  'nordrhein westfalen|north rhine westphalia|northrhine westphalia|nrw|nw': 'koeln|cologne|koln, duesseldorf|dusseldorf, dortmund, essen, duisburg, bochum, wuppertal, bielefeld, bonn, muenster|munster, gelsenkirchen, moenchengladbach|monchengladbach, aachen, krefeld, oberhausen, hagen, hamm, leverkusen, paderborn, siegen, guetersloh|gutersloh, neuss, ratingen, solingen, muelheim, juelich|julich, bergisch gladbach, recklinghausen, bottrop, troisdorf, monheim, detmold, lemgo, iserlohn, dueren, meerbusch, verl, herford, minden',
  'niedersachsen|lower saxony|ni': 'hannover|hanover, braunschweig|brunswick, oldenburg, osnabrueck|osnabruck, wolfsburg, goettingen|gottingen, salzgitter, hildesheim, lueneburg, celle, emden, lingen, stade, wilhelmshaven, garbsen, peine',
  'sachsen|saxony|sn': 'leipzig, dresden, chemnitz, zwickau, goerlitz, freiberg, bautzen, plauen',
  'sachsen anhalt|saxony anhalt|st': 'magdeburg, halle, dessau, wernigerode, merseburg',
  'thueringen|thuringia|th': 'erfurt, jena, weimar, gera, ilmenau, eisenach, gotha',
  'brandenburg|bb': 'potsdam, cottbus, frankfurtoder, gruenheide|grunheide, schoenefeld, oranienburg, wildau',
  'rheinland pfalz|rhineland palatinate|rp': 'mainz, ludwigshafen, koblenz, trier, kaiserslautern, worms, ingelheim, speyer, neustadt an der weinstrasse, montabaur, landau',
  'saarland|sl': 'saarbruecken|saarbrucken, saarlouis, homburg, neunkirchen, st ingbert',
  'schleswig holstein|sh': 'kiel, luebeck|lubeck, flensburg, neumuenster, norderstedt, itzehoe, luebbecke',
  'mecklenburg vorpommern|mecklenburg western pomerania|mv': 'rostock, schwerin, greifswald, stralsund, wismar, neubrandenburg',
};
const cityNames = new Map<string, string>(), stateNames = new Map<string, string>(), stateOf = new Map<string, string>();
for (const [names, cities] of Object.entries(statePlaces)) {
  const [state, ...aliases] = names.split('|');
  // Two-letter codes are only read as a whole part ("München, BY"), see readPart.
  for (const name of [state, ...aliases]) stateNames.set(name, state);
  for (const [city, ...others] of cities.split(', ').map(item => item.split('|'))) { stateOf.set(city, state); for (const name of [city, ...others]) cityNames.set(name, city); }
}
// "Sachsen" must not also match inside "Sachsen-Anhalt" or "Niedersachsen", so longer names are tried first.
const anyOf = (names: Iterable<string>) => new RegExp(`(?<![a-z0-9])(?:${[...names].sort((a, b) => b.length - a.length).join('|')})(?![a-z0-9])`, 'g');
const cityPattern = anyOf(cityNames.keys()), statePattern = anyOf([...stateNames.keys()].filter(name => name.length > 2));
const germany = /(?<![a-z])(?:germany|deutschland(?:weit)?|bundesweit|deu|allemagne|alemania)(?![a-z])/;
const open = /(?<![a-z])(?:europe|europa|european union|eu|emea|dach|worldwide|weltweit|anywhere|global|international)(?![a-z])/;
const setup = /(?<![a-z])(?:remote(?: jobs?)?|hybrid|in|ganz|raum|home ?office|mobile[sr]? arbeiten|vor ort|on ?site|flexible|flexibel|bei|area|region|metropolregion|greater|multiple locations|verschiedene standorte|including|inklusive|\d+ other countries|hq|headquarters?|zentrale|office|(?:place|location) not (?:stated|given)|ort nicht genannt)(?![a-z])/g;
const foreignCountry = anyOf(`austria oesterreich osterreich switzerland schweiz suisse svizzera france frankreich netherlands niederlande nederland the~netherlands belgium belgien belgique belgie luxembourg luxemburg poland polen polska
czechia czech~republic tschechien slovakia hungary ungarn romania rumaenien bulgaria bulgarien croatia serbia slovenia greece griechenland turkey tuerkei turkiye spain spanien espana portugal italy italien italia ireland irland united~kingdom england
scotland wales uk gb great~britain denmark daenemark sweden schweden norway norwegen finland finnland estonia latvia lithuania ukraine russia israel egypt morocco nigeria kenya south~africa uae united~arab~emirates saudi~arabia qatar india indien pakistan
bangladesh china hong~kong singapore singapur japan korea south~korea taiwan vietnam thailand philippines malaysia indonesia australia australien new~zealand canada kanada mexico mexiko brazil brasilien argentina colombia chile peru usa us u~s united~states
north~america south~america latin~america americas latam apac asia africa malta cyprus iceland armenia georgia
alabama alaska arizona arkansas california colorado connecticut delaware florida hawaii idaho illinois indiana iowa kansas kentucky louisiana maine maryland massachusetts michigan minnesota mississippi missouri montana nebraska nevada new~hampshire
new~jersey new~mexico north~carolina north~dakota ohio oklahoma oregon pennsylvania rhode~island south~carolina south~dakota tennessee texas utah vermont virginia west~virginia wisconsin wyoming ontario quebec british~columbia alberta`.split(/\s+/).map(name => name.replaceAll('~', ' ')));
const foreignCity = anyOf(`wien vienna graz linz salzburg innsbruck klagenfurt villach dornbirn bregenz zuerich zurich genf geneva geneve basel bern berne lausanne luzern lucerne winterthur zug lugano st~gallen schaffhausen baar amsterdam rotterdam utrecht eindhoven den~haag the~hague
delft groningen leiden nijmegen tilburg breda arnhem haarlem hoofddorp amersfoort enschede maastricht almere den~bosch veldhoven paris lyon marseille toulouse nantes bordeaux lille strasbourg strassburg nice grenoble rennes montpellier sophia~antipolis bruxelles brussels bruessel
antwerp antwerpen gent ghent leuven liege warsaw warschau warszawa krakow krakau wroclaw breslau gdansk poznan lodz katowice prague prag praha brno bruenn ostrava bratislava budapest bucharest bukarest cluj iasi timisoara sofia zagreb belgrade belgrad ljubljana athens athen thessaloniki
istanbul ankara madrid barcelona valencia malaga sevilla seville bilbao lisbon lissabon lisboa porto rome rom roma milan mailand milano turin torino bologna dublin cork london manchester cambridge oxford edinburgh glasgow bristol birmingham leeds copenhagen kopenhagen kobenhavn aarhus
stockholm gothenburg goeteborg malmoe malmo oslo bergen helsinki espoo tallinn riga vilnius kyiv kiev tel~aviv dubai abu~dhabi cairo bangalore bengaluru hyderabad pune mumbai delhi new~delhi gurgaon gurugram noida chennai shanghai beijing shenzhen tokyo seoul sydney melbourne toronto
vancouver montreal new~york nyc san~francisco los~angeles boston chicago seattle austin denver atlanta miami dallas houston palo~alto san~jose mountain~view washington sao~paulo buenos~aires bogota mexico~city
cardiff swansea southampton portsmouth brighton belfast nottingham sheffield liverpool newcastle leicester coventry aberdeen norwich exeter milton~keynes guildford maidenhead upon~tyne upon~thames
hengelo zwolle apeldoorn dordrecht zoetermeer leeuwarden alkmaar amstelveen schiphol rijswijk hilversum venlo roermond heerlen ijsselstein aan~den aan~de saint~denis nanterre levallois~perret courbevoie boulogne~billancourt rouen reims angers dijon sur~seine
aix~en~provence solothurn olten neuchatel frauenfeld schlieren dietikon kloten aarau nyon wetzikon`.split(/\s+/).map(name => name.replaceAll('~', ' ')));
const foreignCodes = new Set('AL AK AZ AR CA CO CT FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC AT CH NL FR BE PL ES IT UK GB US PT IE DK SE NO FI CZ LU HU RO'.split(' '));
/** Feeds write "Gräfelfing", "Graefelfing" and "Grafelfing". */
const plainVowels = (text: string) => text.replace(/([aou])e/g, '$1');
const has = (pattern: RegExp, text: string) => text.search(pattern) >= 0;

type Part = { cities: string[]; states: string[]; germany: boolean; country: boolean; foreign: boolean; open: boolean; rest: string; town: string };
function readPart(raw: string): Part {
  const text = fold(raw), code = raw.trim();
  const cities = [...text.matchAll(cityPattern)].map(match => cityNames.get(match[0])!);
  const states = [...text.matchAll(statePattern)].map(match => stateNames.get(match[0])!);
  // BE is Berlin after a German city and Belgium elsewhere; readOffice looks at the neighbour.
  if (/^[A-Z]{2}$/.test(code) && stateNames.has(text)) states.push(stateNames.get(text)!);
  const rest = text.replace(germany, ' ').replace(open, ' ').replace(setup, ' ').replace(/\s+/g, ' ').trim();
  const country = has(foreignCountry, text) || /^[A-Z]{2}$/.test(code) && foreignCodes.has(code);
  return {
    cities, states, germany: germany.test(text) || code === 'DE' || code === 'D', country, foreign: country || has(foreignCity, text), open: open.test(text),
    // A postcode alone names no town that a track could ask for.
    rest, town: cities.length || /^[\d ]+$/.test(rest) || /^[A-Z]{2}$/.test(code) && states.length ? '' : rest.replace(statePattern, ' ').replace(/\s+/g, ' ').trim(),
  };
}
/** `towns` are named places that are not in the list above. */
type Place = { cities: Set<string>; states: Set<string>; germany: boolean; foreign: boolean; open: boolean; towns: Set<string> };
/** Reads "Paris, France; Berlin", "Remote (Germany)" or "Berlin, CT, USA" office by office. */
function readPlace(location: string): Place {
  const place: Place = { cities: new Set(), states: new Set(), germany: false, foreign: false, open: false, towns: new Set() };
  const text = location.slice(0, 600).replace(/frankfurt\s*(?:\(\s*oder\s*\)|an der oder|\/\s*oder)/gi, 'Frankfurtoder').replace(/[()[\]]/g, ',');
  for (const office of text.split(/[;|/•\n]|\s(?:or|oder|and|und|&|\+)\s/i)) {
    const parts = office.split(/,|\s[-–—]\s/).filter(part => part.trim()).map(readPart);
    const delaware = /\b(?:wilmington|newark|dover)\b/i.test(office) || parts.some(part => part.country);
    for (const [index, part] of parts.entries()) {
      if (part.town) place.towns.add(part.town);
      if (part.open) place.open = true;
      if (part.germany && !(delaware && office.match(/\bDE\b/) && !germany.test(fold(office)))) place.germany = true;
      if (part.cities.length || part.states.length) {
        // "Berlin, CT" and "Freiburg, Schweiz" are abroad; in "Berlin, London, UK" the country belongs to London.
        const next = parts.slice(index + 1).find(item => item.rest || item.country || item.germany);
        const abroad = part.country || next?.country && !next.cities.length && !(part.cities.includes('berlin') && /\bBE\b/.test(office)) || parts.length === 2 && index === 1 && parts[0].country;
        if (!abroad) { for (const city of part.cities) { place.cities.add(city); place.states.add(stateOf.get(city)!); } for (const state of part.states) place.states.add(state); continue; }
      }
      if (part.foreign && !(part.country && /\bBE\b/.test(office) && place.cities.has('berlin'))) place.foreign = true;
    }
  }
  if (place.cities.size || place.states.size) place.germany = true;
  return place;
}
// German feeds, plus a career-page system used mostly by German companies, whose offices often have no country.
const germanSource = /arbeitnow|adzuna|jooble|personio/i;
// Arbeitnow mixes its other country sites into the German feed; only the address of a posting shows it.
const foreignSite = /^https?:\/\/(?:www\.)?arbeitnow\.(?!com(?:[/:?#]|$))/i;
type Where = Pick<Posting, 'location' | 'remote' | 'source'> & { url?: string };
const placeInGermany = (place: Place, posting: Where) =>
  place.germany || !foreignSite.test(posting.url ?? '') && (place.open && (posting.remote || /remote/i.test(posting.location)) || !place.foreign && germanSource.test(posting.source));
export const inGermany = (posting: Where) => placeInGermany(readPlace(posting.location), posting);

/** The town a track asks for, written the German way for job sites; undefined for a state, a country or "Remote". */
export function wantedTown(location: string): string | undefined {
  const { cities, towns, states } = readPlace(location), [city] = cities;
  if (city) return city === 'frankfurtoder' ? 'Frankfurt (Oder)' : city.replace(/([aou])e(?!$)/g, (_, vowel: string) => ({ a: 'ä', o: 'ö', u: 'ü' })[vowel]!);
  return towns.size && !states.size ? location.split(',')[0]!.trim() : undefined;
}

/** Only a town of the lists above, in Germany or abroad: an ending like "- Kiel" in a title is then a place and not a subject. */
export const knownTown = (text: string) => { const name = fold(text); return !!name && (cityNames.has(name) || !name.replace(foreignCity, '').trim()); };

// Towns next to the large cities, mostly on their S-Bahn. Names that other regions share (Brühl, Stein, Sulzbach) are left out.
const neighbours = ([
  ['muenchen', 'parsdorf, vaterstetten, gilching, aschheim, garching, ismaning, unterfoehring, ottobrunn, neubiberg, taufkirchen, unterhaching, oberhaching, haar, feldkirchen, poing, gruenwald, pullach, planegg, martinsried, graefelfing, krailling, gauting, starnberg, wessling, oberpfaffenhofen, germering, puchheim, olching, fuerstenfeldbruck, dachau, karlsfeld, oberschleissheim, unterschleissheim, eching, neufahrn, hallbergmoos, freising'],
  ['nuernberg, erlangen, fuerth', 'nuernberg, erlangen, fuerth, herzogenaurach, schwabach, zirndorf, oberasbach, cadolzburg, feucht, wendelstein, roethenbach, lauf an der pegnitz, eckental, forchheim'],
  ['berlin', 'potsdam, schoenefeld, wildau, koenigs wusterhausen, gruenheide, hoppegarten, bernau, oranienburg, hennigsdorf, falkensee, teltow, kleinmachnow, stahnsdorf, grossbeeren, ludwigsfelde'],
  ['hamburg', 'norderstedt, ahrensburg, barsbuettel, glinde, reinbek, wedel, schenefeld, pinneberg, halstenbek, quickborn, seevetal, buxtehude'],
  ['frankfurt', 'eschborn, offenbach, bad homburg, oberursel, kronberg, schwalbach am taunus, hofheim am taunus, neu isenburg, dreieich, langen, moerfelden walldorf, kelsterbach, raunheim, ruesselsheim, bad vilbel, maintal, hanau'],
  ['stuttgart', 'esslingen, ludwigsburg, kornwestheim, waiblingen, fellbach, ostfildern, filderstadt, leinfelden echterdingen, sindelfingen, boeblingen, leonberg, gerlingen, ditzingen, renningen, weissach'],
  ['koeln', 'leverkusen, bergisch gladbach, huerth, frechen, pulheim, kerpen, erftstadt, wesseling, troisdorf, siegburg, niederkassel, roesrath, dormagen, monheim, langenfeld'],
] as const).map(([cities, towns]) => ({ cities: cities.split(', '), known: towns.split(', '), other: anyOf(towns.split(', ').map(plainVowels)) }));
/** Names from the list above are compared as a whole; others may carry a postcode or an addition. */
const nextTo = (city: string, place: Place) => neighbours.some(({ cities, known, other }) => cities.includes(city) && (known.some(town => place.cities.has(town)) || [...place.towns].some(town => has(other, plainVowels(town)))));

/** 0 when a wanted place fits, a small penalty when it may fit, undefined when it does not. */
function placePenalty(track: SearchTrack, place: Place, posting: Posting) {
  const remote = posting.remote || /\bremote\b/i.test(posting.location);
  // Only a posting that names no town, or one next door, can suit a wanted city; without any place at all nothing speaks for it.
  const unnamed = !place.cities.size && !place.towns.size;
  let possible = unnamed && !place.states.size && !!posting.location.trim();
  for (const location of track.locations) {
    const wanted = readPlace(location), text = fold(location);
    if (wanted.cities.size) {
      if ([...wanted.cities].some(city => place.cities.has(city))) return 0;
      if ([...wanted.cities].some(city => unnamed ? place.states.has(stateOf.get(city)!) : nextTo(city, place))) possible = true;
    } else if (wanted.states.size) { if ([...wanted.states].some(state => place.states.has(state))) return 0; }
    else if (wanted.germany || wanted.open) return 0;
    else if (/\b(?:remote|home ?office)\b/.test(text)) { if (remote) return 0; }
    else if (text && ` ${fold(posting.location)} `.includes(` ${text} `)) return 0;
  }
  // Companies that write only "Germany" are few. A job platform does it for every job, and most of them are elsewhere.
  return remote ? 5 : possible ? unnamed && !place.states.size && !posting.companyId ? 25 : 10 : undefined;
}

// ---- Kind of job -------------------------------------------------------------------------------------------------

type Kind = SearchTrack['employmentTypes'][number];
const workingStudent = /\b(?:werkstud(?:ent|ier)\w*|working students?|student (?:assistant|worker|job|employee)|studentische[rn]? (?:aushilfe|hilfskraft|mitarbeit\w*)|wissenschaftliche hilfskraft|studentenjob|hiwi|shk|whk)\b/;
const internship = /\b(?:[a-z]*praktikum\w*|praktika|praktikant\w*|internships?|interns?|praxissemester)\b/;
const thesis = /\b(?:\w*(?:masterarbeit|bachelorarbeit|abschlussarbeit|diplomarbeit)\w*|thesis)\b/;
const doctoral = /\b(?:doktorand\w*|promovend\w*|promotions(?:stelle|student|projekt)\w*|doctoral|phd (?:student|candidate|position|researcher|project|thesis|fellow)\w*)\b|^phd\b|\bphd$/;
const apprenticeship = /\b(?:ausbildung\w*|auszubildende\w*|azubis?|duale[snr]? stud\w+|dual study|schuelerpraktikum|schulpraktikum)\b/;
// "Student" alone is a student job, but "Student Success Manager" is not.
const loneStudent = /^(?:student(?:in|en)?|studierende[rn]?)\b(?! (?:success|advis|service|support|recruit|affair|counsel|experience|life|housing|care|loan)\w*)/;
const enrolled = /\b(?:immatrikuliert\w*|eingeschriebene[rn]? stud\w+|als student\w* eingeschrieben|(?:currently|are|be|must be|still) enrolled|enrolled (?:student|as a|at an?|in an?)|immatrikulationsbescheinigung|enrol?lment certificate)\b/;
const statedType = /\b(?:employment type|job type|contract type|beschaeftigungsart|anstellungsart|vertragsart|jobtyp)\b(.{0,60})/;

/** What the posting offers. The title decides; the text only when it states the type or requires enrolment. */
function jobKinds(title: string, description: () => string): Set<Kind> | undefined {
  const kinds = new Set<Kind>(), name = fold(plainGender(title));
  if (apprenticeship.test(name)) return;
  const read = (text: string) => {
    if (workingStudent.test(text)) kinds.add('Working student');
    if (internship.test(text)) kinds.add('Internship');
  };
  read(name);
  // "Research Intern (PhD)" is an internship for doctoral students.
  if (doctoral.test(name) || kinds.size && /\bphd\b/.test(name)) return kinds.add('PhD');
  if (thesis.test(name)) kinds.add('Internship').add('Working student');
  if (!kinds.size && loneStudent.test(name)) kinds.add('Working student');
  if (kinds.size) return kinds;
  const text = description();
  read(text.match(statedType)?.[1] ?? '');
  if (!kinds.size && enrolled.test(text)) { read(text); if (!kinds.size) kinds.add('Internship').add('Working student'); }
  return kinds.size ? kinds : kinds.add('Job');
}

// ---- Relevance ---------------------------------------------------------------------------------------------------

/** Words that name a level, a contract or nothing at all say nothing about the subject of a track. */
const filler = new Set('working student werkstudent werkstudentin studentin internship intern praktikum praktikant pflichtpraktikum trainee junior entry level graduate job jobs phd doktorand and und or oder of in im for fuer the der die das mit with a an m w d f x role stelle position'.split(' '));
/** Too common to prove a match alone: "Data" must not find every data centre, "Engineer" not every engineer. */
const generic = new Set('data analysis science engineer business software research consulting management project product digital it system platform development entwicklung specialist associate assistant expert team operation technical tech technology quality process strategy marketing finance sale modeling automation model tool report reporting cloud web database informatik'.split(' '));
type Term = { words: string[]; specific: string[]; name: boolean; related?: boolean };
const termCache = new WeakMap<SearchTrack, Term[]>();
function trackTerms(track: SearchTrack) {
  let terms = termCache.get(track);
  if (!terms) {
    const { name, german } = trackNames(track), found = new Map<string, Term>();
    for (const [index, text] of [name, german ?? '', ...track.keywords].entries()) for (const part of text.split(/\s+[/|]\s+|[;,]/)) {
      const parts = [...new Set(tokens(part).filter(word => !filler.has(word)))], key = [...parts].sort().join(' ');
      if (parts.length && !found.has(key)) found.set(key, { words: parts, specific: parts.filter(word => !generic.has(word)), name: index < 2 });
    }
    // Machine learning jobs are often called AI jobs. Only the title counts here, because every company text mentions AI.
    if (!found.has('ai') && [...found.values()].some(term => term.words.some(word => word === 'ml' || word === 'deeplearning'))) found.set('ai', { words: ['ai'], specific: ['ai'], name: false, related: true });
    termCache.set(track, terms = [...found.values()]);
  }
  return terms;
}


/** All words of the term close together, in any order ("Analyse von Daten" for "data analysis"). */
const near = (text: string[], positions: Map<string, number[]>, { words }: Term) =>
  (positions.get(words[0]) ?? []).some(at => words.every(word => text.slice(Math.max(0, at - words.length - 1), at + words.length + 2).includes(word)));

/** 0–65: how clearly a title names the subject of a track. */
function titlePoints(terms: Term[], title: string[]) {
  const positions = new Map(title.map(word => [word, [title.indexOf(word)]]));
  return Math.max(0, ...terms.map(term => {
    if (term.related) return title.includes('ai') ? 40 : 0;
    if (term.words.length > 1 || term.specific.length) {
      if (term.words.every(word => title.includes(word))) return (term.words.length > 1 ? near(title, positions, term) ? 60 : 50 : 50) + (term.name ? 5 : 0);
      if (term.specific.length && term.specific.every(word => title.includes(word))) return 45;
    }
    // A track named "Research" has no better word, but "data" alone is everywhere.
    return term.name && term.words.length === 1 && term.words[0] !== 'data' && title.includes(term.words[0]!) ? 40 : 0;
  }));
}

const executive = /\b(?:head of|head|director|direktor|vp|vice president|chief|c[tdief]o|geschaeftsfuehrer|bereichsleit\w*|abteilungsleit\w*|hauptabteilungsleit\w*)\b/;
const senior = /\b(?:senior|sr|principal|staff|lead(?! gen)|teamlead|team lead|leiter|teamleit\w*|leitung|expert|experte)\b/;
const manager = /\b\w*manager(?:in)?\b/, ownWork = /\b(?:product|produkt|project|projekt|program|programm) ?manager(?:in)?\b/;
const early = /\b(?:junior|jr|entry level|trainee|graduate|absolvent\w*|berufseinsteiger\w*|berufseinstieg|einsteiger|young professional)\b/;
// Each word is read in one way only; overlapping alternatives ("of", "of professional") take exponential time.
const years = /\b(?:([5-9]|1\d)\+? (?:years|jahren?)|(?:five|fuenf|seven|sieben|ten|zehn) (?:years|jahren?)) (?:(?:of|an|professional|relevant|relevante|einschlaegige|mehrjaehrige) ){0,6}(?:\w+ )?(?:experience|\w*erfahrung)\b/;
const otherWork = ['sale', 'vertrieb', 'account', 'recruiter', 'recruiting', 'hr', 'legal', 'jurist', 'buchhalter', 'accountant', 'nurse', 'pflege', 'marketing', 'techniker', 'mechatroniker', 'elektroniker', 'fahrer', 'verkaeufer', 'steuer', 'tax'];
const german = /\b(?:und|der|die|das|wir|mit|fuer|deine?|ihre?|sie|bei|auf)\b/g, english = /\b(?:and|the|we|with|for|your|you|our|are|to|of)\b/g;

/**
 * Cheap look at a title, or an address that contains it, before a job page is opened. 0 sorts out only what cannot fit: another kind of job,
 * or a title that names a subject without any word of the tracks. A higher number fits better, so its page is opened first.
 */
export function titleFit(title: string, tracks: SearchTrack[]) {
  const kinds = jobKinds(title.replace(/[-_/]+/g, ' '), () => '');
  if (!kinds) return 0;
  const all = tokens(title), words = all.filter(word => !filler.has(word) && !/^\d+$/.test(word)), name = fold(plainGender(title)), regular = kinds.has('Job');
  return Math.max(0, ...tracks.filter(track => track.enabled && (regular || track.employmentTypes.some(type => kinds.has(type)))).map(track => {
    const terms = trackTerms(track);
    if (words.length && !terms.some(term => term.words.some(word => words.includes(word)))) return 0;
    const doubt = !regular ? 0 : executive.test(name) || !track.employmentTypes.includes('Job') ? 100 : senior.test(name) ? 30 : 0;
    return Math.max(1, titlePoints(terms, all) + (regular ? 0 : 5) - doubt);
  }));
}

/** Company feeds list only open jobs, so there an older date matters less; above this age it is an advert that never ends. */
export const boardAgeDays = 300;
// "Worldwide" and long lists of countries bring many applicants and often other contracts.
const wide = /\b(?:\d+ other countries|worldwide|weltweit|anywhere|global)\b/i;

/**
 * Cheap check of one posting against the approved tracks. The score (0–100) only orders the postings for the matcher:
 * up to 65 for the title, 20 for the text, 10 for freshness and 5 for student and starter jobs, minus doubts.
 * `maxAgeDays` applies to job sites; postings of company feeds stay up to `boardAgeDays` and move down with age.
 */
export function relevance(posting: Posting, tracks: SearchTrack[], { maxAgeDays, now = new Date() }: { maxAgeDays: number; now?: Date }): { score: number; trackIds: string[] } | undefined {
  const active = tracks.filter(track => track.enabled && track.approved);
  if (!active.length) return;
  const posted = posting.postedAt ? Date.parse(posting.postedAt) : NaN, age = Math.max(0, (now.getTime() - posted) / 86_400_000);
  if (age > (posting.companyId ? Math.max(maxAgeDays, boardAgeDays) : maxAgeDays)) return;
  let folded: string | undefined;
  const text = () => folded ??= fold(plainGender(posting.description.slice(0, 12_000)));
  const kinds = jobKinds(posting.title, text);
  if (!kinds) return;
  const name = fold(plainGender(posting.title)), regular = kinds.has('Job');
  if (regular && executive.test(name)) return;
  const place = readPlace(posting.location);
  if (!placeInGermany(place, posting)) return;

  let shared = Number.isNaN(age) ? 3 : Math.round(age <= maxAgeDays ? 10 * (1 - age / Math.max(1, maxAgeDays)) : -20 * (age - maxAgeDays) / (boardAgeDays - maxAgeDays));
  if (wide.test(posting.location)) shared -= 15;
  const starter = !regular || early.test(name), isSenior = !starter && senior.test(name), isManager = !starter && manager.test(name) && !ownWork.test(name);
  if (starter) shared += 5;
  if (regular && years.test(text())) shared -= 10;
  const title = tokens(posting.title);
  let body: string[] | undefined;
  const positions = new Map<string, number[]>();
  let best = 0;
  const trackIds: string[] = [];
  for (const track of active) {
    if (!track.employmentTypes.some(type => kinds.has(type))) continue;
    const penalty = placePenalty(track, place, posting);
    if (penalty === undefined) continue;
    const terms = trackTerms(track);
    const titleScore = titlePoints(terms, title);
    if (!body) { body = tokens(posting.description.slice(0, 12_000)); for (const [index, word] of body.entries()) { const list = positions.get(word); if (list) list.push(index); else positions.set(word, [index]); } }
    // Ordinary words that are also tool names prove nothing inside running text.
    const hits = terms.filter(term => !term.related && (term.words.length > 1 || term.specific.length) && !/^(?:go|c)$/.test(term.words.join(' ')) && near(body!, positions, term)).length;
    // Company boilerplate ("we are an AI company") gives one or two hits everywhere, so the text alone needs more.
    if (!titleScore && hits < (terms.some(term => term.words.some(word => title.includes(word))) ? 2 : 3)) continue;
    let score = titleScore + (titleScore ? Math.min(20, hits * 5) : Math.min(35, hits * 7)) + shared - penalty;
    // A senior title stays visible but moves down, more so for someone who also looks for student jobs.
    if (isSenior || isManager && !terms.some(term => term.name && term.words.includes('management'))) score -= track.employmentTypes.length > 1 ? 30 : 15;
    if (otherWork.some(word => title.includes(word) && !terms.some(term => term.words.includes(word)))) score -= 25;
    if (track.languages.length === 1) {
      const de = text().match(german)?.length ?? 0, en = text().match(english)?.length ?? 0;
      if (track.languages[0] === 'English' ? de > en * 2 : en > de * 2) score -= 10;
    }
    trackIds.push(track.id);
    best = Math.max(best, score, 1);
  }
  return trackIds.length ? { score: Math.min(100, Math.round(best)), trackIds } : undefined;
}

// ---- Identity ----------------------------------------------------------------------------------------------------

const legalForms = new Set('gmbh mbh ggmbh se ag kg kgaa co ug haftungsbeschraenkt ev eg ohg gbr inc ltd llc plc corp bv nv sa sarl sas deutschland germany'.split(' '));
/** Company name without legal form: "Muster Daten GmbH & Co. KG" and "Muster Daten" are the same employer. */
export function companyKey(name: string) {
  const all = fold(name.replace(/(?<!\p{L})(\p{L})\.\s?(?=\p{L}(?!\p{L}))/gu, '$1')).split(' ').filter(word => word !== 'and' && word !== 'und');
  let end = all.length;
  while (end > 1 && legalForms.has(all[end - 1])) end--;
  return all.slice(0, end).join(' ');
}

/** The same for one job on every source. When in doubt two postings stay separate: a duplicate is better than a lost job. */
export function jobKey({ title, company, location, source = '', sourceId = '' }: Pick<Posting, 'title' | 'company' | 'location'> & Partial<Pick<Posting, 'source' | 'sourceId'>>) {
  const place = readPlace(location);
  const sorted = (names: Set<string>) => [...names].sort().join('+');
  const where = sorted(place.cities) || [sorted(place.states), sorted(place.towns)].filter(Boolean).join(':');
  const name = fold(plainGender(title)).split(' ').filter(word => word !== 'and' && word !== 'und').join(' ');
  // Some job sites write "isaraerospace" for "Isar Aerospace". Without a company only the posting itself can be the same job.
  return [companyKey(company).replaceAll(' ', '') || `${source}:${sourceId}`, name, where].join('|');
}

/** "German" or "English" when a text is clearly one of them. */
function textLanguage(text: string) {
  const plain = fold(text.slice(0, 12_000)), de = plain.match(german)?.length ?? 0, en = plain.match(english)?.length ?? 0;
  return de > 2 && de > en * 2 ? 'German' : en > 2 && en > de * 2 ? 'English' : undefined;
}
const wordsOf = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu));
/** Share of the shorter text's words that the other one has too. */
const overlap = (left: Set<string>, right: Set<string>) => [...left].filter(word => right.has(word)).length / Math.max(1, Math.min(left.size, right.size));
/** Two postings with the same key are one job when their texts use mostly the same words. */
export const sameText = (left: string, right: string) => overlap(wordsOf(left), wordsOf(right)) >= 0.5;

/**
 * Some sites list the German and the English version of one advert as two postings. Returns the ones to leave out, so that each opening stays once.
 * Every German text gets at most one English partner: with two German texts and one English text, two openings stay. In doubt both stay.
 */
export function languageTwins<T extends { posting: Posting; key: string }>(items: T[], keep: (item: T) => number): Set<T> {
  const groups = new Map<string, T[]>(), out = new Set<T>();
  for (const item of items) { const id = `${item.posting.source}|${item.key}`, group = groups.get(id); if (group) group.push(item); else groups.set(id, [item]); }
  for (const group of groups.values()) {
    if (group.length < 2 || group.length > 40) continue;
    const texts = group.map(item => ({ item, language: textLanguage(item.posting.description), words: wordsOf(item.posting.description) }));
    // Repeats in one language belong together first.
    const openings = (language: string) => texts.filter(text => text.language === language).reduce<(typeof texts)[]>((all, text) => { const same = all.find(([first]) => overlap(first!.words, text.words) >= 0.5); if (same) same.push(text); else all.push([text]); return all; }, []);
    const pairs = openings('German').flatMap(left => openings('English').map(right => ({ left, right, score: overlap(left[0]!.words, right[0]!.words) })));
    const taken = new Set<string>(), id = (texts: { item: T }[]) => texts[0]!.item.posting.sourceId;
    // Translations still share names, numbers and tools; real pairs had at least 9 % of their words in common.
    for (const { left, right } of pairs.filter(pair => pair.score >= 0.08).sort((a, b) => b.score - a.score)) {
      if (taken.has(id(left)) || taken.has(id(right))) continue;
      taken.add(id(left)).add(id(right));
      const best = (texts: { item: T }[]) => Math.max(...texts.map(text => keep(text.item)));
      for (const text of best(left) >= best(right) ? right : left) out.add(text.item);
    }
  }
  return out;
}
