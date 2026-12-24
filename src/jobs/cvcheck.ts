import type { Fact } from '../domain.ts';
import { hasEmail, isContact, redactContact, type CvParagraph, type CvStructure, type DocxEdit } from './docx.ts';
import type { CvCheck, Job, KeywordCheck, LayoutCheck, MatchOutput } from './types.ts';

type Keyword = MatchOutput['keywords'][number];
type Posting = Pick<Job, 'title' | 'company' | 'description'> & { location?: string };
type JobText = Posting & { match?: { keywords?: Keyword[] } };
/** What proves something about the person: accepted facts, already without contact data. */
export type ProofFact = Pick<Fact, 'id' | 'category' | 'label' | 'value'> & { fields?: { label: string; value: string }[] | Record<string, string> };

export const maxKeywords = 16;

// ---- Text as whole words ----

type Token = { start: number; end: number; rawStart: number; rawEnd: number; capital: boolean; capitals: boolean; stray: boolean };
/** The words of a text without the spaces and hyphens between them, so "Power BI", "Power-BI" and "PowerBI" read the same. A comma, a dot or a new line stays a border. */
type Index = { raw: string; text: string; tokens: Token[]; starts: Map<number, number>; languages?: Levels };

const tokenPattern = /\.net(?![\p{L}\p{N}])|[\p{L}\p{N}]+(?:\+\+|#(?![\p{L}\p{N}]))?/giu, softGap = /^(?:[^\S\n]|[-‐‑/&()'’]){0,3}$/;
const fold = (text: string) => text.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
const tidy = (text: string) => text.normalize('NFKC').replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, '').replace(/(?<=[\p{L}\p{N}])\.(?=(?:js|io)(?![\p{L}\p{N}]))/giu, '')
  .replace(/(?<![\p{L}\p{N}])(M|B)\.?[^\S\n]?Sc(?![\p{L}\p{N}])/gu, '$1Sc').replace(/(?<![\p{L}\p{N}])Ph\.[^\S\n]?D(?![\p{L}\p{N}])/gu, 'PhD');

/** What may follow "R-" or "C-"; "C-Level", "C-Bogen" and "R-Wert" are no languages. */
const lettersWork = /^-(?:program|code|coding|kenntnis|erfahrung|skill|paket|pack|skript|script|studio|entwickl|develop|shiny|markdown|basier|based|bibliothek|librar|sprach|lang|projekt|project|anwendung|umgebung|grundlagen|compiler)/i;
/** "R" and "C" are also initials, driving licences and parts of "R&D"; "Go" is also a verb, and "Power BI" alone is not business intelligence in general. */
function isStray(raw: string, token: string, start: number, end: number) {
  if (token.length > 2) return false;
  const before = raw.slice(Math.max(0, start - 40), start), next = raw.slice(end, end + 12);
  if (/^go$/i.test(token)) return /^[\s-]{1,2}(?:to|live|beyond|ahead|for|get|with|through|out|big|on)(?!\p{L})/iu.test(next);
  if (token.length > 1) return /^bi$/i.test(token) && /power[\s-]?$/i.test(before);
  const single = /^\s?[&+]\s?\p{L}(?![\p{L}\p{N}+#])/u;
  // "Anna R." alone on a line, or after a word such as "Supervisor". "Advanced R." alone on a line is the language.
  const name = /(?:(?:^|\n)[^\S\n]*(?!(?:advanced|basics?|base|embedded|ansi|modern|tools?|languages?|software|programm\p{L}*|statisti\p{L}*|sprachen?|kenntnisse|fortgeschritten\p{L}*|\p{L}*analys[ei]s?)[^\S\n])|(?<!\p{L})(?:by|von|bei|supervisor|betreuer(?:in)?|prof|dr|frau|herrn?|mrs?|ms)[.:]?[^\S\n]+(?:\p{Lu}[\p{L}'-]*[^\S\n]+)?)\p{L}[\p{L}'-]*[^\S\n]+$/iu;
  return !/\p{Lu}/u.test(token) || /^(?:['’+]|\/\d)/.test(next) || single.test(next) || /(?<![\p{L}\p{N}])\p{L}\s?[&+]\s?$/u.test(before)
    || /^-\p{L}/u.test(next) && !lettersWork.test(next) || /(?<!(?:embedded|ansi))-$/i.test(before) && /\p{L}-$/u.test(before) || /^c$/i.test(token) && /(?:[°º\d]|grad|objective)\s?$/i.test(before)
    || /^\.\s?\p{L}/u.test(next) && (!before.trim() || /(?:\n|\.|\p{Lu}[\p{L}'-]*)[^\S\n]*$/u.test(before) || /(?<!\p{L})(?:von|by|bei|herrn?|frau|mrs?|ms|prof|dr|supervisor|betreuer(?:in)?|contact|kontakt)[.:]?\s*$/iu.test(before))
    || /^\.(?:\s|,|$)/.test(next) && /\p{Lu}[\p{L}'-]*[^\S\n]+$/u.test(before) && name.test(before)
    || /(?:klasse|class|vitamin|hepatitis|serie|series|plan|führerschein|lizenz|typ|type|level|gebäude|building|haus|block|phase|kategorie|category|option|gruppe|group|grade|note|stufe|modell|model|zone|raum|room|abschnitt|section|appendix|anhang|score|team)\s?$/i.test(before);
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
const needsCapital = new Set('excel word access spark swift rust ruby scala react hive flask julia make oracle looker snowflake spring express teams outlook go r c prefect dagster superset flink iceberg dash shiny jest master airflow'.split(' '));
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
Kafka|Apache Kafka
Spark|Apache Spark
Airflow|Apache Airflow
Hadoop|Apache Hadoop
Flink|Apache Flink
BigQuery|Google BigQuery
Data Visualization|Data Visualisation
`);
/** Spoken languages, English = German. They have their own rules below: "Deutsche Bahn" says nothing about German. */
const spokenPairs = `German=Deutsch
English=Englisch
French=Französisch
Spanish=Spanisch
Italian=Italienisch
Portuguese=Portugiesisch
Dutch=Niederländisch
Polish=Polnisch
Czech=Tschechisch
Hungarian=Ungarisch
Romanian=Rumänisch
Greek=Griechisch
Swedish=Schwedisch
Danish=Dänisch
Norwegian=Norwegisch
Finnish=Finnisch
Russian=Russisch
Ukrainian=Ukrainisch
Turkish=Türkisch
Kurdish=Kurdisch
Arabic=Arabisch
Hebrew=Hebräisch
Persian|Farsi=Persisch|Farsi
Hindi=Hindi
Urdu=Urdu
Chinese|Mandarin=Chinesisch|Mandarin
Japanese=Japanisch
Korean=Koreanisch
Vietnamese=Vietnamesisch`;
/** English = German. A translation proves a word, but a program that looks for the German word does not find the English one. */
const pairs = `${spokenPairs}
ML|Machine Learning=Maschinelles Lernen|Maschinellem Lernen
AI|Artificial Intelligence=KI|Künstliche Intelligenz
Data Analysis|Data Analytics=Datenanalyse|Analyse von Daten
Data Visualization=Datenvisualisierung
Data Cleaning=Datenbereinigung
Data Quality=Datenqualität
Database=Datenbank
Statistics=Statistik
Computer Science=Informatik
Business Informatics=Wirtschaftsinformatik
Mathematics=Mathematik
Physics=Physik
Economics=Wirtschaftswissenschaften|Volkswirtschaftslehre
Business Administration=BWL|Betriebswirtschaftslehre
Mechanical Engineering=Maschinenbau
Electrical Engineering=Elektrotechnik
Project Management=Projektmanagement
Software Development=Softwareentwicklung
Image Processing=Bildverarbeitung
Accounting=Buchhaltung|Rechnungswesen
Market Research=Marktforschung
Quality Management=Qualitätsmanagement`.trim().split('\n').map(line => line.split('=').flatMap(side => group(side)));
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
const sameSpelling = byKey(spellings), sameMeaning = byKey(pairs.map(sides => sides.flat())), otherLanguage = new Map<string, Set<string>>();
for (const [english, german] of pairs) for (const [names, foreign] of [[english, german], [german, english]]) for (const name of names) otherLanguage.set(name, new Set(foreign));
const others = (map: Map<string, Set<string>>, keys: string[]) => keys.flatMap(key => [...map.get(key) ?? []]);
/** One name for all spellings, so a list does not show a word twice. */
const canonical = (key: string) => { for (const form of forms(key)) { const names = sameSpelling.get(form); if (names) return [...names][0]; } return forms(key).at(-1)!; };

// ---- "Python-Kenntnisse" asks for Python ----

const known = (text: string) => { const parts = text.split(/\s*[/,&]\s*|-?\s+(?:und|and)\s+/); return parts.every(part => /^[RC]$/.test(part) || forms(keyOf(part)).some(key => knownKeys.has(key) || sameSpelling.has(key) || sameMeaning.has(key) || implied.has(key))); };
/** Words that say nothing alone: "Projekt" in a CV is no "Projekterfahrung". */
const vague = /^(?:it|edv|pc|computer|software|hardware|office|web|internet|daten|data|tools?|technik|technical|technisch|programmier|programming|coding|fach|grund|basis|basic|vor|sprach|language|fremdsprachen?|produkt|product|branchen?|industrie|industry|markt|market|methoden|menschen|kunden|customers?|clients?|team|teams|projekte?n?|projects?|berufs?|work|working|führungs?|leadership|praxis|praktische|practical|management|soft|hard|people|social|präsentations?|presentation|kommunikations?|communication|analyse|analytical|user|business|bereich|area|spezial|rechts|labor|auslands?)$/i;
/** The skill itself without "Kenntnisse", "Erfahrung" or "skills" around it. "Sehr gute" stays, because no fact proves it. */
function coreOf(word: string) {
  const plain = word.replace(/\s+(?:in )?(?:Wort und Schrift|word and writing|(?:written|spoken) and (?:written|spoken))$/i, '').replace(/^((?:grund|basis|basic )?(?:kenntnisse|erfahrung(?:en)?|knowledge|experience|skills)\s+(?:in|im|mit|with|of|von)\s+(?:(?:der|dem|den|the)\s+)?)(.+)$/i, (all, _lead: string, rest: string) => vague.test(rest) ? all : rest);
  const [, stem = '', join = '', ending = ''] = /^(.*?[^\s-])([\s-]*)((?:sprach)?kenntnisse?n?|erfahrung(?:en)?|skills?|experience|knowledge)$/i.exec(plain) ?? [];
  if (!stem || vague.test(stem)) return plain;
  if (known(stem)) return stem;
  return join === '-' && (/^(?:sprach)?kenntnis|^skill/i.test(ending) || /\p{Lu}.*\p{Lu}|\d/u.test(stem)) ? stem : plain;
}

// ---- Spoken languages ----

const languages = new Map(pairs.slice(0, spokenPairs.split('\n').length).flatMap(sides => sides.flat().map(name => [name, sides] as const)));
const languageName = `(?:${[...languages.keys()].join('|')})`, skillWord = '(?:sprach)?(?:kenntnisse?n?|skills?|niveau)', cefr = '(?<![a-z0-9])[abc][12](?![a-z0-9])';
/** What may follow a language that stands for itself: a border, a level, "skills" or a small word. "Deutsche Bahn" and "German market" have none of them. */
const border = `\\s*(?:$|[.,;:?!|/()\\[\\]–—•·=&+]|-(?:\\s|$|${languageName}|[abc][12]))|\\s+(?:-|${cefr}|${languageName}|niveau|level|fluen|native|mother|mutter|verhandlungs|fliessend|sehr gut|gut(?![a-z])|very|good|excellent|advanced|grundkenn|intermediate|basic|beginner|proficien|conversational|certificat|zertifikat|speaker|writ|spoken|in wort|(?:to|into|for|with|at|on|as|auf|als|fuer|mit|bei|ins?|or|oder)(?![a-z]))`;
const mention = new RegExp(`(?<![a-z0-9])(?<name>${languageName})(?:e[nr]? sprach(?:e|kenntnisse?n?)|[ -]?${skillWord}(?![a-z])| language(?: skills)?(?![a-z])|(?=${border}|\\s+(?:and|und)\\s+(?:[a-z]+ ){0,2}${languageName}(?:[ -]?${skillWord})?(?:${border})|(?<=(?<![a-z])auf ${languageName})\\s))`, 'g');
const native = /(?<!(?:near|nearly|almost|fast)[ -])(?:native|mother tongue|muttersprach)/, nativeBefore = /(?:native|native language|mother tongue|muttersprach[a-z]*)\s*[:(–-]?\s*$/;
const levelBefore = new RegExp(`(?:^|[,;:|(/–]\\s*)(${cefr})[ -]*(?:(?:level|niveau|in|auf)\\s+)*$`), levelOfNext = new RegExp(`[,;|/]\\s*${cefr}[ -]*(?:(?:level|niveau|in)\\s+)*$`);
/** A level that is only a goal, or belongs to a course that may not be finished. */
const unfinished = /(?<![a-z])(?:course|goal|target|aim|progress|prepar|towards|until|[a-z]*kurs|ziel|bis|vorbereitung|angestrebt)/;
const highest = (text: string) => Math.max(0, ...text.split(/[,;()]/).filter(part => !unfinished.test(part)).map(part => {
  // "B1/B2" is between the two, so only the lower one is sure.
  const levels = [...part.replace(new RegExp(`(${cefr})\\s*[/–-]\\s*${cefr}`, 'g'), '$1').matchAll(new RegExp(cefr, 'g'))].map(([level]) => (level.charCodeAt(0) - 97) * 2 + Number(level[1]));
  return native.test(part) ? 6 : Math.max(0, ...levels);
}));
type Levels = Map<string, number>;
/** Every language a text names as a language, with its highest level on the same line: 1 for A1 to 6 for C2 and native, 0 when no level stands there. */
function languagesIn(text: string): Levels {
  const found: Levels = new Map();
  for (const line of tidy(text).split('\n')) {
    const clean = fold(certain(line, true)), all = [...clean.matchAll(mention)];
    if (!all.length || /nationalit|staatsangehoerig|staatsbuerger|citizen/.test(clean)) continue;
    all.forEach((match, at) => {
      const from = at ? all[at - 1].index + all[at - 1][0].length : 0, end = match.index + match[0].length, next = all[at + 1]?.index ?? clean.length;
      const before = clean.slice(Math.max(from, match.index - 30), match.index), after = clean.slice(end, Math.min(next, end + 45)).split(/\.\s/)[0];
      const level = nativeBefore.test(before) ? 6 : highest(levelBefore.exec(before)?.[1] ?? '') || highest(all[at + 1] ? after.replace(levelOfNext, '') : after);
      found.set(match.groups!.name, Math.max(found.get(match.groups!.name) ?? 0, level));
    });
  }
  return found;
}
const languageFiller = new RegExp(`(?<![a-z])(?:e[nr]? )?(?:(?:sprach|grund)?kenntnisse?n?|skills?|knowledge|language|sprache|in|of|auf|at|und|and|wort|schrift|word|writing|written|spoken|niveau|level|mind|mindestens|minimum|min|at least|ab|or higher|oder hoeher)(?![a-z])`, 'g');
/** A keyword that asks for one language and perhaps a level, and for nothing else. "Sehr gute Deutschkenntnisse" asks for more than a fact can show. */
function languageOf(word: string) {
  const text = fold(tidy(word)), names = [...text.matchAll(new RegExp(`(?<![a-z0-9])${languageName}(?=e[nr]? sprach|${skillWord}|[^a-z0-9]|$)`, 'g'))];
  if (names.length !== 1) return undefined;
  const levels = [...text.matchAll(new RegExp(cefr, 'g'))].map(([level]) => highest(level));
  let rest = text.replace(names[0][0], ' ').replace(new RegExp(cefr, 'g'), ' ').replace(languageFiller, ' ');
  if (levels.length) rest = rest.replace(/(?<![a-z])(?:sehr|gutes?|very|good|excellent|fluent|fliessend(?:es)?|verhandlungssicher(?:es)?)(?![a-z])/g, ' ');
  return /[a-z0-9]/.test(rest) ? undefined : { name: names[0][0], level: levels.length ? Math.min(...levels) : 0 };
}

type Search = { keys: string[]; language?: { names: string[]; level: number }; parts?: Search[] };
/** 'cv': the word in any spelling. 'translation': only its names in the other language. 'proof': both, and tools that prove it. */
function searchFor(given: string, mode: 'cv' | 'translation' | 'proof' = 'cv'): Search {
  const spoken = languageOf(given);
  if (spoken) {
    const sides = languages.get(spoken.name)!, own = sides.find(side => side.includes(spoken.name))!, foreign = sides.flat().filter(name => !own.includes(name));
    return { keys: [], language: { names: mode === 'cv' ? own : mode === 'translation' ? foreign : sides.flat(), level: spoken.level } };
  }
  const word = coreOf(given), proof = mode === 'proof';
  let keys = forms(keyOf(word));
  const add = (more: string[]) => { keys = [...new Set([...keys, ...more])]; };
  add(others(sameSpelling, keys));
  if (mode === 'translation') { const own = new Set(keys); keys = others(otherLanguage, keys).filter(key => !own.has(key)); add(others(sameSpelling, keys)); }
  if (proof) { add(others(sameMeaning, keys)); add(others(sameSpelling, keys)); add(keys.flatMap(key => implied.get(key) ?? [])); add(others(sameSpelling, keys)); }
  // "HTML/CSS" is also there when a list names both.
  const parts = word.split(/\s*[/,&+]\s*|-?\s+(?:und|and)\s+/).filter(Boolean);
  if (parts.length < 2 || /\+\+/.test(word) || !parts.every(part => keyOf(part).length > 2 || /^(?:R|C|C#|Go|JS|TS|ML|AI|KI|BI)$/.test(part))) return { keys };
  const searches = parts.map(part => searchFor(part, mode));
  return { keys: searches.some(part => part.language) ? [] : keys, parts: searches };
}
const speaks = (levels: Levels, { names, level }: NonNullable<Search['language']>) => names.some(name => (levels.get(name) ?? -1) >= level);
const holds = (index: Index, { keys, language, parts }: Search): boolean => language ? speaks(index.languages ??= languagesIn(index.raw), language) : keys.some(key => findKey(index, key)) || !!parts?.every(part => holds(index, part));
/** Every part stands there, at least one of them only in the other language. */
const holdsTranslation = (index: Index, word: string) => { const own = searchFor(word), other = searchFor(word, 'translation'); return holds(index, other) || !!own.parts?.every((part, at) => holds(index, part) || holds(index, other.parts![at])); };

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
  { word: 'R', pattern: /(?:[,/(;•\n]|[^\S\n]&(?=[^\S\n])|(?<!\p{L})(?:and|und|or|oder|in|mit|with|wie))[^\S\n]{0,3}R(?=[^\S\n]{0,3}(?:[,/);\n]|&[^\S\n]|\.\s|(?:and|und|or|oder)(?!\p{L})|$))/gu },
  // A "German company" asks for nothing, so a language needs a level or a word like "skills" beside it.
  ...['Deutsch', 'German', 'Englisch', 'English'].map(word => ({ word, pattern: new RegExp(`(?<!\\p{L})(?:${word}(?=[^.\\n]{0,40}(?:kenntnisse|skills|(?<!\\p{L})(?:[ABC][12]|fluent|native|Niveau|level|fließend|verhandlungssicher)(?!\\p{L})))|(?:fluent|fluency|proficien\\p{L}{1,3}|native|good|excellent|gutes?|fließend(?:es)?|verhandlungssicher(?:es)?)(?: in)?(?: written| spoken| and| und| Deutsch| German| Englisch| English|,){0,4} ${word}(?!\\p{L}))`, 'gu') })),
  { word: 'Go', pattern: /[,/(][^\S\n]{0,3}Go(?=[^\S\n]{0,3}[,/)])/gu },
];
const optional = /(?<!\p{L})(?:von vorteil|vorteilhaft|wünschenswert|idealerweise|gerne? (?:gesehen|auch)|optional|nice[- ]to[- ]have|(?:is|are|as|ist|sind) (?:a |ein )?(?:big |strong |real )?(?:plus|bonus|advantage)|a plus|ein plus|bonus|ideally|preferred|preferably|desirable|beneficial)(?!\p{L})/iu;

const softSkill = /^(?:(?:gute |ausgeprägte |hohe |starke |strong |good |excellent |great )?(?:team|kommunikation|communication|motivation|eigeninitiative|initiative|selbst(?:st)?ändig|eigenverantwort|zuverlässig|flexib|belastbar|engagement|kreativ|creativ|neugier|curio|sorgfalt|sorgfältig|analytische[srn]? denk|analytical (?:think|mind|skill)|problem[- ]?(?:solving|lös)|lernbereit|willingness|hands[- ]on|proaktiv|proactiv|organi[sz]ation(?:stalent|al skill|sfähig)|zeitmanagement|time management|interpersonal|soft skill|leidenschaft|passion|begeister|enthusias|verantwortungsbewusst|ownership|attention to detail|self[- ]))/iu;
const personalWord = /^(?:e-?mail(?:[- ]?adresse)?|telefon(?:nummer)?|phone(?: number)?|handy(?:nummer)?|adresse|address|name|linkedin(?:[- ]profil\p{L}*)?|xing|lebenslauf|cv|resume|anschreiben|cover letter|zeugnisse?|geburtsdatum|date of birth|nationalität|nationality|m\/w\/d|w\/m\/d|m\/f\/d)$/iu;
const legalForm = /(?:^|\s)(?:gmbh|ag|se|kg|kgaa|ug|e\.?\s?v\.?|inc\.?|ltd\.?|llc|co\.?|&)(?=\s|$)/giu;

const postingText = (job: Pick<Job, 'title' | 'description'>) => `${job.title}\n${job.description}`;
/** Names directly after "Ansprechpartnerin:" or a title. Without the colon, "Contact Management" is a skill. */
const person = /(?<!\p{L})(?:(?:Ansprech(?:partner|person)|Kontakt|Contact|Recruiter)[^\n:]{0,25}:\s{0,3}(?:(?:Frau|Herrn?|Mrs?\.?|Ms\.?|Dr\.|Prof\.)[^\S\n]+)*(\p{Lu}[\p{L}'-]*(?:[^\S\n]\p{Lu}[\p{L}'-]*){1,2})|(?:(?:Frau|Herrn?|Mrs?\.?|Ms\.?|Dr\.|Prof\.)[^\S\n]+)+(\p{Lu}[\p{L}'-]*(?:[^\S\n]\p{Lu}[\p{L}'-]*){0,2}))/gu, titled = /^(?:Frau|Herrn?|Mrs?\.?|Ms\.?|Miss|Dr\.?|Prof\.?)\s+\p{Lu}/u;
const lastWord = (name: string) => keyOf(name.replace(/\s\([^)]*\)$/, '').split(/\s/).at(-1)!);
const cities = 'Berlin|Hamburg|München|Munich|Köln|Cologne|Frankfurt|Frankfurt am Main|Stuttgart|Düsseldorf|Leipzig|Dortmund|Essen|Bremen|Dresden|Hannover|Hanover|Nürnberg|Nuremberg|Duisburg|Bochum|Bonn|Münster|Karlsruhe|Mannheim|Augsburg|Aachen|Heidelberg|Erlangen|Potsdam|Freiburg|Mainz|Darmstadt|Deutschland|Germany|Europa|Europe|Remote|Home Office'.split('|').map(keyOf);
/** Keeps only words that really stand in the posting and say something about skills. What fails is dropped silently: it says nothing about the job. */
export function verifyKeywords(found: Keyword[], job: Posting): Keyword[] {
  const text = postingText(job), index = indexOf(text), surnames = new Set([...text.matchAll(person)].map(match => lastWord(match[1] ?? match[2]))), where = new Set([...cities, ...(job.location ?? '').split(/[,;/|()–]|\s-\s/).map(keyOf), keyOf(job.location ?? '')]);
  const isPerson = (word: string) => titled.test(word) || /^\p{Lu}[\p{Ll}'-]+(?:[\s-]\p{Lu}[\p{Ll}'-]+){0,3}(?:\s\([^)]*\))?$/u.test(word) && surnames.has(lastWord(word));
  const company = keyOf(job.company.replace(legalForm, ' ')), kept = new Map<string, Keyword>();
  for (const { word: given, importance } of found) {
    const word = given.replace(/\s+/g, ' ').trim().replace(/^["'„“”«»•*-]+\s*|\s*["'“”«»,;:]+$/gu, '').replace(/^([^.]*)\.$/, '$1').trim(), core = coreOf(word), written = [word, core].find(item => forms(keyOf(item)).some(form => findKey(index, form))) ?? (languageOf(word) && holds(index, searchFor(word)) ? word : undefined);
    if (!written) continue;
    const key = keyOf(core);
    if (!knownKeys.has(key) && !languageOf(word) && (isPerson(word) || where.has(key))) continue;
    if (!/\p{L}/u.test(word) || word.length > 60 || word.split(' ').length > 6 || softSkill.test(word) || personalWord.test(word) || isContact(word) || redactContact(word) !== word || key === company && !knownKeys.has(key)) continue;
    const name = canonical(key), known = kept.get(name);
    if (known) { if (importance === 'must') known.importance = 'must'; } else if (kept.size < maxKeywords) kept.set(name, { word: written, importance });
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
  const stray = new Set(index.tokens.filter(token => token.stray).map(token => token.rawEnd));
  for (const { word, pattern } of listed) {
    const match = [...raw.matchAll(pattern)].find(item => !stray.has(item.index + item[0].length)), name = canonical(keyOf(word));
    if (match && !found.has(name)) found.set(name, { word, at: match.index + match[0].length - 1 });
  }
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

// In doubt a skill is not proven: the writer may use every proven word.
/** A whole part about a wish or about something the person cannot do. */
const wished = /(?<!\p{L})(?:interest(?:ed)? in|interess(?:e|iert) (?:an|mich)|would (?:like|love)|möchte|(?:want|wants|willing|plan|planning|like|hope|going) to|(?:currently|am|started|still) learning|lerne (?:ich|gerade|aktuell|derzeit)|heard (?:of|about)|gehört|new to me|neu für mich|(?:no|little|hardly any) (?:\p{L}+ )?(?:experience|knowledge)|(?:keine?|kaum|wenig) (?:\p{L}+ )?(?:erfahrung|kenntnisse)|not yet|noch nicht|(?:planned|geplant)\s*$)(?!\p{L})/iu;
const refused = /(?<!\p{L})(?:not(?! only| just)|never|nicht(?! nur)|nie|niemals|hardly|barely|kaum)(?!\p{L})|n['’]t(?!\p{L})/iu;
/** From here on a part says what is missing: "Docker, no Kubernetes". "No. 1" and "No-code" are names. */
const lacking = /(?<!\p{L})(?:(?:noch )?kein\p{L}*|no|without|ohne|except|außer|instead of|rather than|unlike|statt|anstatt)(?!\p{L}|-\p{L}|\.?\s*\d).*$/iu;
/** A part that says only this speaks about the word before it: "Docker (planned)", "Docker: none". */
const onlyDoubt = /^\W*(?:(?:is|still|currently|noch|gerade|derzeit|aktuell)\s+)*(?:no(?:ne|pe|t yet|t)?|nein|nicht|noch nicht|never|kein\p{L}*(?: (?:kenntnisse|erfahrung))?|no (?:knowledge|experience)|planned|geplant|learning|lerne ich(?: gerade)?|in (?:progress|planning|planung|arbeit|vorbereitung)|angestrebt|not used)(?: yet)?\W*$/iu;
/** The text without its denied and planned parts. Lists have parts between commas and brackets, sentences only whole sentences. */
function certain(text: string, list: boolean) {
  const pieces = text.split(list ? /([,;:()[\]\n|]|[.!?](?=\s))/ : /([;\n]|[.!?](?=\s))/), kept: string[] = [];
  let last = 0, muted = false;
  for (let at = 0; at < pieces.length; at += 2) {
    const part = pieces[at], border = pieces[at + 1] ?? '', doubt = onlyDoubt.test(part);
    // "B1, still learning" keeps the level; "C1 (planned)" does not.
    if (doubt && border !== ':' && !muted && !(pieces[at - 1] === ',' && /^\s*[ABC][12]\s*$/i.test(kept[last] ?? ''))) kept[last] = '';
    // "Planned: Docker, Kafka" is about everything up to the end of the list.
    if ((doubt || wished.test(part) || refused.test(part)) && border === ':') muted = true;
    const good = muted || doubt || wished.test(part) || refused.test(part) ? '' : part.replace(lacking, '');
    if (/\p{L}/u.test(good)) last = kept.length;
    kept.push(good, border);
    if (/[;\n)\].]/.test(border)) muted = false;
  }
  return kept.join('');
}
/** A label that is only a heading for wishes. "Goal tracking app" is a project. */
const wishes = /^\W*(?:(?:my|meine|personal|persönliche|career|berufliche|professional|learning|future|hobb\p{L}*|interests?|interessen)\W+(?:(?:and|und)\s+)?)*(?:interests?|interessen|hobb\p{L}*|goals?|ziele?|lernziele?|wishes|wünsche|(?:planned|geplante?)(?: (?:skills?|courses?|kurse?|certificat\p{L}*|zertifikat\p{L}*|kenntnisse))?)\W*$/iu;
/** Words in a question or beside a "yes" that leave open what is true. */
const unclear = /(?<!\p{L})(?:no|not|never|without|nein|nicht|nie|kein\p{L}*|noch kein\p{L}*|ohne|little|wenig|kaum|hardly|want|wish|would|could|should|plan|planning|hope|will|learn|(?:are you|currently|still|started) learning|need|interested|new|heard|möcht\p{L}*|würd\p{L}*|woll\p{L}*|willst|plan(?:st|en)|lern\p{L}*|brauch\p{L}*|interess\p{L}*|neu|gehört)(?!\p{L})/iu;
/** The only questions where a plain "yes" says that the person knows X. */
const clearQuestions = [
  /^do you (?:know|speak|use|work with|have (?:(?:any|some|practical|work) )?(?:experience|knowledge) (?:with|in|of|using)) (.+)\?$/i, /^have you (?:ever |already )?(?:used|worked with|programmed in) (.+)\?$/i,
  /^are you (?:familiar with|experienced (?:in|with)|proficient in|fluent in) (.+)\?$/i, /^can you (?:use|speak|work with|program in) (.+)\?$/i, /^(?:is|are) (.+) (?:one|part) of your skills\?$/i,
  /^(?:kennst du|kennen sie|beherrschst du|beherrschen sie|sprichst du|sprechen sie|nutzt du|nutzen sie|arbeitest du mit|arbeiten sie mit|programmierst du in|programmieren sie in) (.+)\?$/i, /^(?:kannst du|können sie) (.+?)(?: sprechen| benutzen| programmieren)?\?$/i,
  /^(?:hast du|haben sie) (?:(?:schon|bereits) )?(?:(?:praktische )?(?:erfahrung(?:en)?|kenntnisse) (?:mit|in) (.+)|mit (.+) gearbeitet|(.+) (?:benutzt|genutzt|verwendet)|(.+kenntnisse))\?$/i,
];
const choice = /(?<!\p{L})(?:or|oder|such as|like|wie|e\.?\s?g|for example|for instance|zum beispiel|z\.?\s?b|etc|usw)(?!\p{L})/iu;
const bareYes = new Set('yes ja of course sure definitely absolutely natürlich klar sicher i do have did can am habe hab ich kann kenne know it in im at an am auf der die das den dem a the for since seit für from on during while my meinem meiner mein one two three several many mehrere mehreren vielen einem einer project projects projekt projekten projekte university uni universität studium studies work job arbeit beruf internship praktikum thesis bachelorarbeit masterarbeit year years jahr jahre jahren month months monate monaten daily täglich weekly often oft regularly regelmäßig very well sehr gut fluent fluently fließend native'.split(' '));
const anyLevel = /(?<![\p{L}\p{N}])[abc][12](?![\p{L}\p{N}])/giu;
type Proof = { index: Index; languages: Levels; confirmed: Index[] };
const nothing = (): Proof => ({ index: indexOf(''), languages: new Map(), confirmed: [] });
function answerProof(label: string, value: string): Proof {
  const questions = label.split(/(?<=[?!.])\s+/).filter(part => part.endsWith('?')), question = (questions.join(' ') || label).trim();
  if (unclear.test(question) || /^\W*(?:no|nope|nein|nee|nö)(?!\p{L}|-\p{L}|\.?\s*\d)/iu.test(value)) return nothing();
  const own = certain(value, false), words = value.toLowerCase().replace(anyLevel, '').match(/\p{L}+/gu) ?? [];
  const isYes = /^(?:yes|ja)$/.test(words[0] ?? '') && words.every(item => bareYes.has(item)) && questions.length === 1 && !choice.test(question);
  const asked = isYes ? clearQuestions.flatMap(form => form.exec(question)?.slice(1).find(Boolean) ?? [])[0] ?? '' : '';
  // "Have you used Docker at work?" asks about Docker; what follows is only where or why.
  const confirmed = asked.replace(/\s+(?:in|at|for|during|im|bei|für|am|an|auf)\s.*$/i, '').split(/\s*[,&]\s*|-?\s+(?:und|and)\s+/).filter(Boolean).map(item => indexOf(coreOf(item)));
  const topic = [...languagesIn(question).keys()], level = value.match(anyLevel);
  const spoken = !topic.length && !/language|sprache|speak|sprech|sprich/i.test(question) ? new Map<string, number>()
    : languagesIn(topic.length === 1 && level && !languagesIn(own).size ? `${topic[0]}: ${own}` : asked && !level ? asked : own);
  return { index: indexOf(own), languages: spoken, confirmed };
}
function proofOf({ category, label, value, fields }: ProofFact): Proof {
  if (category === 'answer') return answerProof(label, value);
  const list = category === 'skill' || category === 'language', details = (Array.isArray(fields) ? fields : Object.entries(fields ?? {}).map(([name, text]) => ({ label: name, value: text }))).filter(field => !onlyDoubt.test(field.label));
  const sure = certain(value, list), first = value.split(/[;\n]|\.\s/)[0];
  if (wishes.test(label) || !/[\p{L}\p{N}]/u.test(sure) || !list && (onlyDoubt.test(value) || wished.test(first))) return nothing();
  return {
    index: indexOf([label, sure, ...details.map(field => certain(field.value, list))].join('\n')), confirmed: [],
    languages: category === 'language' ? languagesIn([`${label}: ${value}`, ...details.map(field => `${field.label}: ${field.value}`)].join(', ').replace(/\n/g, languagesIn(label).size ? ', ' : '\n')) : new Map(),
  };
}
const isWhole = (index: Index, key: string) => { const place = findKey(index, key); return !!place && place.first === index.tokens[0] && place.last === index.tokens.at(-1); };
/** For every keyword the accepted facts that name it, also in the other language. Code compares words, so the user and the writer still have to read the fact. */
export function provenBy(words: string[], facts: ProofFact[]): Map<string, string[]> {
  const indexed = facts.map(fact => ({ id: fact.id, ...proofOf(fact) }));
  const proof = (search: Search): string[] => {
    const direct = indexed.filter(({ index, languages: levels, confirmed }) => search.language ? speaks(levels, search.language) : search.keys.some(key => findKey(index, key) || confirmed.some(item => isWhole(item, key)))).map(({ id }) => id);
    if (direct.length || !search.parts) return direct;
    const parts = search.parts.map(proof);
    return parts.every(ids => ids.length) ? [...new Set(parts.flat())] : [];
  };
  return new Map(words.map(word => [word, proof(searchFor(word, 'proof'))]));
}
/** The lines of the CV with the changes of a draft. */
export function editedLines(paragraphs: Pick<CvParagraph, 'index' | 'text'>[], edits: DocxEdit[] = []) {
  const changed = new Map(edits.map(edit => [edit.paragraph, edit]));
  return paragraphs.flatMap(({ index, text }) => { const edit = changed.get(index); return !edit ? [text] : edit.action === 'remove' ? [] : [edit.text]; });
}
/** Hints for the writer: keywords that accepted facts name, and whether the CV already names them. */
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
      const shown = after ?? before;
      return { word, importance, before: holds(before, search), ...(after ? { after: holds(after, search) } : {}), ...(!holds(shown, search) && holdsTranslation(shown, word) ? { translated: true } : {}), factIds: proof.get(word)! };
    }),
  };
}
