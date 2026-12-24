import type { Fact } from '../domain.ts';
import { hasEmail, isContact, redactContact, type CvParagraph, type CvStructure, type DocxEdit } from './docx.ts';
import type { CvCheck, Job, KeywordCheck, LayoutCheck, MatchOutput } from './types.ts';

type Keyword = MatchOutput['keywords'][number];
type JobText = Pick<Job, 'title' | 'company' | 'description'> & { match?: { keywords?: Keyword[] } };
/** What proves something about the person: accepted facts, already without contact data. */
export type ProofFact = Pick<Fact, 'id' | 'category' | 'label' | 'value'> & { fields?: { label: string; value: string }[] | Record<string, string> };

export const maxKeywords = 16;

// ---- Text as whole words ----

type Token = { start: number; end: number; rawStart: number; rawEnd: number; capital: boolean; capitals: boolean; stray: boolean };
/** The words of a text without the spaces and hyphens between them, so "Power BI", "Power-BI" and "PowerBI" read the same. A comma, a dot or a new line stays a border. */
type Index = { raw: string; text: string; tokens: Token[]; starts: Map<number, number> };

const tokenPattern = /\.net(?![\p{L}\p{N}])|[\p{L}\p{N}]+(?:\+\+|#(?![\p{L}\p{N}]))?/giu, softGap = /^(?:[^\S\n]|[-‐‑/&()'’]){0,3}$/;
const fold = (text: string) => text.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
const tidy = (text: string) => text.normalize('NFKC').replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, '').replace(/(?<=[\p{L}\p{N}])\.(?=(?:js|io)(?![\p{L}\p{N}]))/giu, '')
  .replace(/(?<![\p{L}\p{N}])(M|B)\.?[^\S\n]?Sc(?![\p{L}\p{N}])/gu, '$1Sc').replace(/(?<![\p{L}\p{N}])Ph\.[^\S\n]?D(?![\p{L}\p{N}])/gu, 'PhD');

/** "R" and "C" are also initials, driving licences and parts of "R&D"; "Go" is also a verb, and "Power BI" alone is not business intelligence in general. */
function isStray(raw: string, token: string, start: number, end: number) {
  if (token.length > 2) return false;
  const before = raw.slice(Math.max(0, start - 30), start), next = raw.slice(end, end + 12);
  if (/^go$/i.test(token)) return /^[\s-]{1,2}(?:to|live|beyond|ahead|for|get|with|through|out|big|on)(?!\p{L})/iu.test(next);
  if (token.length > 1) return /^bi$/i.test(token) && /power[\s-]?$/i.test(before);
  return !/\p{Lu}/u.test(token) || /^\s?[&'’+]/.test(next) || /&\s?$/.test(before) || /^-(?:level|suite|teil|klasse|movie|jugend)/i.test(next)
    || /^\.\s?\p{L}/u.test(next) && (!before.trim() || /(?:\n|\.|\p{Lu}[\p{L}'-]*)[^\S\n]*$/u.test(before))
    || /(?:klasse|class|vitamin|hepatitis|serie|series|plan|führerschein|typ|type|level|gebäude|building|haus|block|phase|kategorie|category)\s?$/i.test(before);
}
function indexOf(source: string): Index {
  const raw = tidy(source), tokens: Token[] = [], parts: string[] = [], starts = new Map<number, number>();
  let length = 0, last = 0;
  for (const match of raw.matchAll(tokenPattern)) {
    let [word] = match, rawStart = match.index;
    // "ASP.NET" is the tool; "example.net" is an address.
    if (word[0] === '.' && word !== '.NET' && /[\p{L}\p{N}]/u.test(raw[rawStart - 1] ?? '')) { word = word.slice(1); rawStart++; }
    const rawEnd = match.index + match[0].length;
    if (tokens.length && (rawStart - last > 3 || !softGap.test(raw.slice(last, rawStart)))) { parts.push('\n'); length++; }
    const text = word[0] === '.' ? 'dotnet' : fold(word);
    starts.set(length, tokens.length);
    tokens.push({ start: length, end: length + text.length, rawStart, rawEnd, capital: /^\.?\p{Lu}/u.test(word), capitals: word.length > 1 && word === word.toUpperCase() && word !== word.toLowerCase(), stray: isStray(raw, word, rawStart, rawEnd) });
    parts.push(text); length += text.length; last = rawEnd;
  }
  return { raw, text: parts.join(''), tokens, starts };
}
const keyOf = (word: string) => indexOf(word).text.replaceAll('\n', '');

/** Names that are also ordinary words need their capital letter, short ones all capitals: "IT" is not "it". */
const needsCapital = new Set('excel word access spark swift rust ruby scala react hive flask julia make oracle looker snowflake spring express teams outlook go r c prefect dagster superset flink iceberg dash shiny jest master'.split(' '));
const needsCapitals = new Set('it bi ml dl rag sas or pm ar us hr'.split(' '));
/** Endings that keep the meaning: plural, German cases, a version number and "Excelkenntnisse". */
const plural = /^s$/, germanEnding = /^(?:e|n|en|es)$/, attached = /^(?:\d{1,4}|(?:sprach)?kenntnis(?:se|sen)?|erfahrung(?:en)?|programmierung|skills?)$/;

type Place = { first: Token; last: Token; exact: boolean };
function findKey({ text, tokens, starts }: Index, key: string): Place | undefined {
  if (!key) return undefined;
  for (let from = text.indexOf(key); from >= 0; from = text.indexOf(key, from + 1)) {
    let at = starts.get(from);
    if (at === undefined) continue;
    const first = tokens[at], end = from + key.length;
    if (first.stray && first.end === end || needsCapital.has(key) && !first.capital || needsCapitals.has(key) && !first.capitals) continue;
    while (tokens[at].end < end) at++;
    const last = tokens[at], rest = text.slice(end, last.end);
    if (!rest || key.length > 2 && /[a-z]$/.test(key) && (plural.test(rest) || attached.test(rest) || key.length > 5 && germanEnding.test(rest))) return { first, last, exact: !rest };
  }
  return undefined;
}
/** The word itself and, for a plural, its singular. */
function forms(key: string) {
  const all = [key];
  if (/(?:api|llm|kpi|pipeline|database|dashboard)s$/.test(key) || key.length > 7 && /[^sui]s$/.test(key) && key !== 'kubernetes') all.push(key.slice(0, -1));
  if (key.length > 8 && key.endsWith('en')) all.push(key.slice(0, -1), key.slice(0, -2));
  return all;
}

// ---- The same thing under another name ----

const group = (text: string) => text.trim().split('\n').map(line => line.split('|').map(name => keyOf(name.trim())));
/** Other spellings and short forms: these count as "stands in the CV". GCP is missing on purpose: in health jobs it means Good Clinical Practice. */
const spellings = group(`
Postgres|PostgreSQL|Postgre SQL
JS|JavaScript
TS|TypeScript
ML|Machine Learning
DL|Deep Learning
AI|Artificial Intelligence
KI|Künstliche Intelligenz|Künstlicher Intelligenz|Künstlichen Intelligenz
Maschinelles Lernen|Maschinellem Lernen|Maschinellen Lernens
NLP|Natural Language Processing
LLM|Large Language Model
RAG|Retrieval Augmented Generation
K8s|Kubernetes
Go|Golang
Google Cloud|Google Cloud Platform
AWS|Amazon Web Services
Azure|Microsoft Azure|MS Azure
Excel|MS Excel|Microsoft Excel
PowerPoint|MS PowerPoint|Microsoft PowerPoint
MS Word|Microsoft Word
MS Office|Microsoft Office|Microsoft 365|Office 365|MS Office Paket|Office Paket
Power BI|Microsoft Power BI|MS Power BI
SQL Server|Microsoft SQL Server|MS SQL|MSSQL
scikit-learn|sklearn
Node.js|NodeJS
React|React.js
Vue|Vue.js
C#|C Sharp|CSharp
.NET|dotnet
CI/CD|Continuous Integration
OOP|Object Oriented Programming|Objektorientierte Programmierung
REST API|RESTful API|REST Schnittstelle
BI|Business Intelligence
A/B Testing|A/B Test
ETL|Extract Transform Load
SAP S/4HANA|S/4HANA
BWL|Betriebswirtschaftslehre|Betriebswirtschaft
MSc|Master of Science
BSc|Bachelor of Science
HTML|HTML5
CSS|CSS3
Hugging Face|HuggingFace
Time Series|Timeseries
`);
/** Translations prove a word, but a program that looks for the German word does not find the English one. */
const translations = group(`
German|Deutsch|German language|deutsche Sprache
English|Englisch|English language|englische Sprache
French|Französisch
Spanish|Spanisch
Italian|Italienisch
Turkish|Türkisch
Arabic|Arabisch
Persian|Persisch|Farsi
Russian|Russisch
ML|Machine Learning|Maschinelles Lernen|Maschinellem Lernen
AI|Artificial Intelligence|KI|Künstliche Intelligenz
Data Analysis|Data Analytics|Datenanalyse|Analyse von Daten
Data Visualization|Data Visualisation|Datenvisualisierung
Data Cleaning|Datenbereinigung
Data Quality|Datenqualität
Database|Datenbank
Statistics|Statistik
Computer Science|Informatik
Business Informatics|Wirtschaftsinformatik
Mathematics|Mathematik
Physics|Physik
Economics|Wirtschaftswissenschaften|Volkswirtschaftslehre
Business Administration|BWL|Betriebswirtschaftslehre
Mechanical Engineering|Maschinenbau
Electrical Engineering|Elektrotechnik
Project Management|Projektmanagement
Software Development|Softwareentwicklung
Image Processing|Bildverarbeitung
Accounting|Buchhaltung|Rechnungswesen
Market Research|Marktforschung
Quality Management|Qualitätsmanagement
`);
/** The first one is proven by any of the others, because nobody uses those without it. */
const implied = new Map(group(`
SQL|PostgreSQL|MySQL|SQLite|BigQuery
Python|pandas|NumPy|scikit-learn|PySpark|Django|FastAPI|Flask
R|RStudio|tidyverse|ggplot2
Spark|PySpark
JavaScript|TypeScript|React|Node.js
Git|GitHub|GitLab
Machine Learning|scikit-learn|Deep Learning
`).map(([name, ...tools]) => [name, tools]));
const byKey = (groups: string[][]) => { const map = new Map<string, Set<string>>(); for (const names of groups) for (const name of names) { const all = map.get(name) ?? new Set(); for (const other of names) all.add(other); map.set(name, all); } return map; };
const sameSpelling = byKey(spellings), sameMeaning = byKey(translations);
const others = (map: Map<string, Set<string>>, keys: string[]) => keys.flatMap(key => [...map.get(key) ?? []]);
/** One name for all spellings, so a list does not show a word twice. */
const canonical = (key: string) => { for (const form of forms(key)) { const names = sameSpelling.get(form); if (names) return [...names][0]; } return forms(key).at(-1)!; };

type Search = { keys: string[]; parts?: Search[] };
function searchFor(word: string, proof = false): Search {
  let keys = forms(keyOf(word));
  const add = (more: string[]) => { keys = [...new Set([...keys, ...more])]; };
  add(others(sameSpelling, keys));
  if (proof) { add(others(sameMeaning, keys)); add(others(sameSpelling, keys)); add(keys.flatMap(key => implied.get(key) ?? [])); add(others(sameSpelling, keys)); }
  // "HTML/CSS" is also there when a list names both.
  const parts = word.split(/\s*[/,&+]\s*|\s+(?:und|and)\s+/).filter(Boolean);
  return { keys, ...(parts.length > 1 && !/\+\+/.test(word) && parts.every(part => keyOf(part).length > 2 || /^(?:R|C|C#|Go|JS|TS|ML|AI|KI|BI)$/.test(part)) ? { parts: parts.map(part => searchFor(part, proof)) } : {}) };
}
const holds = (index: Index, { keys, parts }: Search): boolean => keys.some(key => findKey(index, key)) || !!parts?.every(part => holds(index, part));

// ---- Keywords of the posting ----

/** Known skill words for postings ChatGPT has not read. Single letters and words that are mostly something else are left out or need a list around them. */
const knownSkills = `
Python|Java|JavaScript|TypeScript|C++|C#|.NET|Golang|Kotlin|Scala|Rust|Swift|Ruby|PHP|MATLAB|Simulink|SAS|SPSS|Stata|VBA|Bash|Perl|HTML|CSS|SQL|NoSQL|PostgreSQL|MySQL|SQLite|SQL Server|MongoDB|Redis|Cassandra|Neo4j|Elasticsearch|DuckDB|Oracle
pandas|NumPy|SciPy|scikit-learn|TensorFlow|PyTorch|Keras|XGBoost|Matplotlib|Plotly|Streamlit|OpenCV|spaCy|Hugging Face|LangChain|MLflow|Spark|PySpark|Hadoop|Kafka|Airflow|dbt|Databricks|Snowflake|BigQuery|Redshift|Talend|Informatica
AWS|Azure|Google Cloud|Docker|Kubernetes|Terraform|Ansible|Jenkins|GitHub|GitLab|Git|Linux|CI/CD|DevOps|MLOps|REST API|GraphQL|Microservices|FastAPI|Flask|Django|React|Angular|Vue.js|Node.js|Spring Boot|Selenium|Playwright
Power BI|Tableau|Looker|Qlik|Grafana|Excel|Power Query|DAX|Power Automate|Google Analytics|PowerPoint|MS Office|SharePoint|SAP|Salesforce|HubSpot|Jira|Confluence|KNIME|Alteryx|Jupyter|Figma|Photoshop|AutoCAD|SolidWorks|DATEV
Machine Learning|Maschinelles Lernen|Deep Learning|Künstliche Intelligenz|Artificial Intelligence|NLP|Computer Vision|LLM|RAG|Generative AI|Prompt Engineering|Data Science|Data Engineering|Data Analysis|Data Analytics|Datenanalyse|Data Mining|Data Warehouse|Data Lake|Data Modeling|Datenmodellierung|Data Visualization|Datenvisualisierung|Data Governance|Data Quality|Datenqualität|Business Intelligence|ETL|A/B Testing|Statistics|Statistik|Regression|Time Series|Zeitreihenanalyse|Bildverarbeitung|Image Processing|Signalverarbeitung
Scrum|Kanban|Projektmanagement|Project Management|Requirements Engineering|Softwareentwicklung|Software Development|Controlling|Buchhaltung|Accounting|Marktforschung|Market Research|Qualitätsmanagement|Quality Management|GMP|SEO|CRM|ERP|DICOM|HL7|FHIR
Informatik|Computer Science|Wirtschaftsinformatik|Mathematik|Mathematics`.trim().split(/[|\n]/);
const knownKeys = new Set(knownSkills.flatMap(name => { const key = keyOf(name); return [key, ...sameSpelling.get(key) ?? []]; }));
const listed = [
  { word: 'R', pattern: /(?:[,/(;•\n]|(?<!\p{L})(?:and|und|or|oder|in|mit|with|wie))[^\S\n]{0,3}R(?=[^\S\n]{0,3}(?:[,/);\n]|\.\s|(?:and|und|or|oder)(?!\p{L})|$))/u },
  // A "German company" asks for nothing, so a language needs a level or a word like "skills" beside it.
  ...['Deutsch', 'German', 'Englisch', 'English'].map(word => ({ word, pattern: new RegExp(`(?<!\\p{L})(?:${word}(?=[^.\\n]{0,40}(?:kenntnisse|skills|(?<!\\p{L})(?:[ABC][12]|fluent|native|Niveau|level|fließend|verhandlungssicher)(?!\\p{L})))|(?:fluent|fluency|proficien\\p{L}{1,3}|native|good|excellent|gutes?|fließend(?:es)?|verhandlungssicher(?:es)?)(?: in)?(?: written| spoken| and| und| Deutsch| German| Englisch| English|,){0,4} ${word}(?!\\p{L}))`, 'u') })),
  { word: 'Go', pattern: /[,/(][^\S\n]{0,3}Go(?=[^\S\n]{0,3}[,/)])/u },
];
const optional = /(?<!\p{L})(?:von vorteil|vorteilhaft|wünschenswert|idealerweise|gerne? (?:gesehen|auch)|optional|nice[- ]to[- ]have|(?:is|are|as|ist|sind) (?:a |ein )?(?:big |strong |real )?(?:plus|bonus|advantage)|a plus|ein plus|bonus|ideally|preferred|preferably|desirable|beneficial)(?!\p{L})/iu;

const softSkill = /^(?:(?:gute |ausgeprägte |hohe |starke |strong |good |excellent |great )?(?:team|kommunikation|communication|motivation|eigeninitiative|initiative|selbst(?:st)?ändig|eigenverantwort|zuverlässig|flexib|belastbar|engagement|kreativ|creativ|neugier|curio|sorgfalt|sorgfältig|analytische[srn]? denk|analytical (?:think|mind|skill)|problem[- ]?(?:solving|lös)|lernbereit|willingness|hands[- ]on|proaktiv|proactiv|organi[sz]ation(?:stalent|al skill|sfähig)|zeitmanagement|time management|interpersonal|soft skill|leidenschaft|passion|begeister|enthusias|verantwortungsbewusst|ownership|attention to detail|self[- ]))/iu;
const personalWord = /^(?:e-?mail(?:[- ]?adresse)?|telefon(?:nummer)?|phone(?: number)?|handy(?:nummer)?|adresse|address|name|linkedin(?:[- ]profil\p{L}*)?|xing|lebenslauf|cv|resume|anschreiben|cover letter|zeugnisse?|geburtsdatum|date of birth|nationalität|nationality|m\/w\/d|w\/m\/d|m\/f\/d)$/iu;
const legalForm = /(?:^|\s)(?:gmbh|ag|se|kg|kgaa|ug|e\.?\s?v\.?|inc\.?|ltd\.?|llc|co\.?|&)(?=\s|$)/giu;

const postingText = (job: Pick<Job, 'title' | 'description'>) => `${job.title}\n${job.description}`;
/** Keeps only words that really stand in the posting and say something about skills. What fails is dropped silently: it says nothing about the job. */
export function verifyKeywords(found: Keyword[], job: Pick<Job, 'title' | 'company' | 'description'>): Keyword[] {
  const index = indexOf(postingText(job)), company = keyOf(job.company.replace(legalForm, ' ')), kept = new Map<string, Keyword>();
  for (const { word: given, importance } of found) {
    const word = given.replace(/\s+/g, ' ').trim().replace(/^["'„“”«»•*-]+\s*|\s*["'“”«»,;:]+$/gu, '').replace(/^([^.]*)\.$/, '$1').trim(), key = keyOf(word);
    if (!/\p{L}/u.test(word) || word.length > 60 || word.split(' ').length > 6 || softSkill.test(word) || personalWord.test(word) || isContact(word) || redactContact(word) !== word || key === company && !knownKeys.has(key)) continue;
    if (!forms(key).some(form => findKey(index, form))) continue;
    const name = canonical(key), known = kept.get(name);
    if (known) { if (importance === 'must') known.importance = 'must'; } else if (kept.size < maxKeywords) kept.set(name, { word, importance });
  }
  return [...kept.values()];
}
/** Known skill words in the order the posting names them. */
function wordsIn(job: Pick<Job, 'title' | 'description'>): Keyword[] {
  const index = indexOf(postingText(job)), { raw } = index, found = new Map<string, { word: string; at: number }>();
  for (const skill of knownSkills) {
    const key = keyOf(skill), name = canonical(key);
    if (found.has(name)) continue;
    const place = [key, ...sameSpelling.get(key) ?? []].flatMap(item => findKey(index, item) ?? []).sort((left, right) => left.first.rawStart - right.first.rawStart)[0];
    if (place) found.set(name, { word: place.exact ? raw.slice(place.first.rawStart, place.last.rawEnd).replace(/\s+/g, ' ') : skill, at: place.first.rawStart });
  }
  for (const { word, pattern } of listed) { const match = pattern.exec(raw), name = canonical(keyOf(word)); if (match && !found.has(name)) found.set(name, { word, at: match.index + match[0].length - 1 }); }
  return [...found.values()].sort((left, right) => left.at - right.at).slice(0, maxKeywords).map(({ word, at }) => {
    const start = raw.lastIndexOf('\n', at) + 1, end = raw.indexOf('\n', at);
    const from = Math.max(start, at - 200), sentence = raw.slice(from, Math.min(end < 0 ? raw.length : end, at + 200)), cut = at - from;
    const near = `${sentence.slice(0, cut).split(/[.;!?]\s/).at(-1)}${sentence.slice(cut).split(/[.;!?](?:\s|$)/)[0]}`;
    return { word, importance: optional.test(near) ? 'nice' : 'must' };
  });
}
/** The keywords ChatGPT found, or known skill words when the job was not checked yet or before Karva asked for keywords. */
export function keywordsOf(job: JobText): Pick<CvCheck, 'from'> & { keywords: Keyword[] } {
  const found = job.match?.keywords;
  return found?.length ? { from: 'match', keywords: found } : { from: 'words', keywords: wordsIn(job) };
}

// ---- Proof and presence ----

const denied = /(?<!\p{L})(?:no|not|never|none|nope|without|neither|nein|nicht|nie|kein\p{L}*|ohne)(?!\p{L})|n['’]t(?!\p{L})/iu, planned = /(?<!\p{L})(?:want|would like|plan(?:ning)?|hope|möchte|würde|plane|will (?:learn|start)|to learn|lernen)(?!\p{L})/iu;
function factIndex({ category, label, value, fields }: ProofFact) {
  const details = Array.isArray(fields) ? fields.map(field => field.value) : Object.values(fields ?? {});
  if (category !== 'answer') return indexOf([label, value, ...details].join('\n'));
  // "Have you used Tableau?" – "No" is no proof, and the question alone proves nothing.
  if (denied.test(value) || planned.test(value)) return indexOf('');
  return indexOf([value, ...(/^\W*(?:yes|ja)(?!\p{L})/iu.test(value) ? [label] : [])].join('\n'));
}
/** For every keyword the accepted facts that name it, also in the other language. */
export function provenBy(words: string[], facts: ProofFact[]): Map<string, string[]> {
  const indexed = facts.map(fact => ({ id: fact.id, index: factIndex(fact) }));
  const proof = (search: Search): string[] => {
    const direct = indexed.filter(({ index }) => search.keys.some(key => findKey(index, key))).map(({ id }) => id);
    if (direct.length || !search.parts) return direct;
    const parts = search.parts.map(proof);
    return parts.every(ids => ids.length) ? [...new Set(parts.flat())] : [];
  };
  return new Map(words.map(word => [word, proof(searchFor(word, true))]));
}
/** The lines of the CV with the changes of a draft. */
export function editedLines(paragraphs: Pick<CvParagraph, 'index' | 'text'>[], edits: DocxEdit[] = []) {
  const changed = new Map(edits.map(edit => [edit.paragraph, edit]));
  return paragraphs.flatMap(({ index, text }) => { const edit = changed.get(index); return !edit ? [text] : edit.action === 'remove' ? [] : [edit.text]; });
}
/** What the writer may use: keywords that accepted facts prove, and whether the CV already names them. */
export function provenKeywords(job: JobText, facts: ProofFact[], paragraphs: Pick<CvParagraph, 'index' | 'text'>[]) {
  const words = keywordsOf(job).keywords.map(({ word }) => word), proof = provenBy(words, facts), cv = indexOf(editedLines(paragraphs).join('\n'));
  return words.flatMap(word => { const factIds = proof.get(word)!; return factIds.length ? [{ word, factIds, inCv: holds(cv, searchFor(word)) }] : []; });
}

// ---- Layout ----

const sections: [string, RegExp][] = [
  ['work experience', /experience|employment|work history|career|internships?|erfahrung|werdegang|praktika|praktikum|beruf|tätigkeit/i],
  ['education', /education|studies|academic|degrees?|ausbildung|bildung|studium|akademisch/i],
  ['skills', /skills|competenc|technologies|tools|expertise|kenntnisse|fähigkeiten|kompetenzen|qualifikation/i],
];
/** Long and short in words: about three full pages, and less than half a page. */
const longCv = 1300, shortCv = 120;

export function layoutChecks({ lines, margins, textBoxes, pictures, columns, tableShare }: CvStructure): LayoutCheck[] {
  const headings = lines.filter(line => line.length < 60 && line.split(/\s+/).length < 7 && !/[.!?]$/.test(line)).join('\n');
  const absent = sections.filter(([, pattern]) => !pattern.test(headings)).map(([name]) => name), words = lines.reduce((sum, line) => sum + line.split(/\s+/).length, 0);
  const body = lines.join('\n'), inMargins = margins.split('\n').some(line => line && redactContact(line) !== line), inBody = lines.some(line => redactContact(line) !== line);
  const check = (id: string, title: string, ok: boolean, good: string, bad: string): LayoutCheck => ({ id, ok, title, detail: ok ? good : bad });
  return [
    check('contact', 'Contact details', !inMargins || inBody, 'Your contact details are not only in the header or footer.', 'Your contact details are only in the header or footer. Many programs skip that part. Put them into the page itself.'),
    check('email', 'E-mail address', hasEmail(body) || hasEmail(margins), 'Your e-mail address can be read.', 'Karva found no e-mail address as text. Write it out, not only as a link or a picture.'),
    check('headings', 'Section headings', !absent.length, 'The usual sections have clear headings.', `Karva found no usual heading for: ${absent.join(', ')}. Programs look for simple headings such as “Experience”, “Education” and “Skills”.`),
    check('columns', 'Columns', columns < 2, 'The text runs in one column.', 'The page has several columns. Some programs mix up the order of the lines. One column is safer.'),
    check('textbox', 'Text boxes', !textBoxes.trim(), 'No text is hidden in text boxes.', 'Some text stands in text boxes. Many programs skip them. Move the text into normal lines.'),
    check('tables', 'Tables', tableShare <= 0.5, tableShare ? 'Only a small part stands in a table. Most programs can read that.' : 'The layout uses no tables with several columns.', 'Most of the text stands in a table. Newer programs can read that, some older ones mix up the lines.'),
    check('pictures', 'Pictures', pictures < 2 && !(pictures && words < shortCv), pictures ? 'There is one picture. Programs skip it, so it must not contain text.' : 'There are no pictures.', 'The file has pictures. Programs cannot read words, icons or skill bars inside them. Write that information as text.'),
    check('length', 'Length', words >= shortCv && words <= longCv, 'The length is usual.', words < shortCv ? 'There is very little readable text. Perhaps a part of it is inside a picture.' : 'The CV is long. One or two pages are usual in Germany for students and first jobs.'),
  ];
}

// ---- The whole check ----

export function cvCheck({ job, paragraphs, structure, edits, facts, pdf }: {
  job: JobText; paragraphs: Pick<CvParagraph, 'index' | 'text'>[]; structure: CvStructure; edits?: DocxEdit[]; facts: ProofFact[]; pdf?: CvCheck['pdf'];
}): CvCheck {
  const { from, keywords } = keywordsOf(job), proof = provenBy(keywords.map(({ word }) => word), facts);
  const before = indexOf(editedLines(paragraphs).join('\n')), after = edits && indexOf(editedLines(paragraphs, edits).join('\n'));
  return {
    from, layout: layoutChecks(structure), ...(pdf ? { pdf } : {}),
    keywords: keywords.map(({ word, importance }): KeywordCheck => {
      const search = searchFor(word);
      return { word, importance, before: holds(before, search), ...(after ? { after: holds(after, search) } : {}), factIds: proof.get(word)! };
    }),
  };
}
