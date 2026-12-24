import type { Fact } from '../domain.ts';
import { periods, permitLabel, redactContact } from './docx.ts';
import type { CvEdit, Draft, DraftIssue, Job } from './types.ts';

type JobText = Pick<Job, 'title' | 'company' | 'location' | 'description'>;
type Term = { name: string; pattern: RegExp; impliedBy?: RegExp };

export const maxLetterWords = 380;
const before = '(?<![\\p{L}\\p{N}])', after = '(?![\\p{L}\\p{N}+#])';
const words = (source: string, flags = 'iu') => new RegExp(`${before}(?:${source})${after}`, flags);
const term = (name: string, source = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), impliedBy?: string, flags = 'iu'): Term => ({ name, pattern: words(source, flags), ...(impliedBy ? { impliedBy: words(impliedBy) } : {}) });
/** Names that are also normal words ("Excel", "Spark", "React") only count with their capital letter. */
const cased = (name: string, impliedBy?: string) => term(name, undefined, impliedBy, 'u');

/** Tools and methods people list as skills. An unknown name is still caught by its shape or its capital letter. */
const terms: Term[] = [
  term('Python', 'python|pyspark'), term('Java'), term('JavaScript', 'java ?script', 'js|typescript|node\\.?js|react'), term('TypeScript'), term('C++'), term('C#'), cased('Scala'), cased('Julia'), cased('Rust'), cased('Swift'), cased('Ruby'),
  term('Golang'), term('Kotlin'), term('MATLAB'), term('SAS'), term('SPSS'), term('Stata'), term('VBA'), term('PHP'), term('Bash', 'bash|shell[- ]script(?:s|ing)?', 'linux|shell'), term('HTML', 'html5?'), term('CSS', 'css3?'),
  { name: 'R', pattern: /(?<![\p{L}\p{N}&.])R(?![\p{L}\p{N}&.'’+#-])/u, impliedBy: words('rstudio|tidyverse|ggplot2?|r-[\\p{L}]+') },
  term('SQL', '(?:my|postgre|t-|pl/|no)?sql', 'postgres|sqlite|bigquery|snowflake'), term('PostgreSQL', 'postgres(?:ql)?'), term('MySQL'), term('SQLite'), term('NoSQL', 'nosql', 'mongodb|cassandra|redis|dynamodb'), term('MongoDB'), term('Redis'), term('Cassandra'), term('Neo4j'), term('Elasticsearch'), term('DuckDB'), term('Oracle'),
  term('pandas'), term('NumPy'), term('SciPy'), term('scikit-learn', 'scikit[- ]learn|sklearn'), term('TensorFlow'), term('PyTorch'), term('Keras'), term('XGBoost'), term('LightGBM'), term('Matplotlib'), term('seaborn'), term('Plotly'), term('Streamlit'), term('OpenCV'), term('spaCy'), term('NLTK'), term('Hugging Face', 'hugging ?face'), term('LangChain'), term('LlamaIndex'), term('OpenAI'), term('MLflow'), term('Kubeflow'), term('Weights & Biases', 'weights (?:&|and) biases|wandb'),
  cased('Spark', 'pyspark|spark'), term('PySpark'), term('Hadoop'), cased('Hive'), term('Kafka'), cased('Flink'), term('Airflow'), cased('Dagster'), cased('Prefect'), term('dbt'), term('Databricks'), cased('Snowflake'), term('BigQuery'), term('Redshift'), cased('Fivetran'), term('Talend'), term('Informatica'), term('Delta Lake'), cased('Iceberg'),
  term('AWS', 'aws|amazon web services', 'sagemaker|ec2|s3'), term('Azure'), term('Google Cloud', 'gcp|google cloud(?: platform)?', 'bigquery|vertex ai'), term('SageMaker'), term('Vertex AI'), term('Docker'), term('Kubernetes', 'kubernetes|k8s'), term('Terraform'), term('Ansible'), term('Jenkins'), term('GitHub Actions'), term('GitLab CI'), term('Git', 'git', 'github|gitlab'), term('Linux', 'linux|ubuntu|debian'),
  term('Power BI', 'power ?bi'), term('Tableau'), cased('Looker'), term('Qlik', 'qlik(?:view|sense)?|qlik sense'), term('Metabase'), term('Grafana'), cased('Superset'), cased('Excel', 'excel|(?:ms|microsoft) office'), term('Power Query'), { name: 'DAX', pattern: words('DAX(?!-(?:Konzern|Unternehmen|notiert)|[ -](?:compan|30|40))') }, term('Power Automate'), term('Google Analytics'), term('SAP'), term('Salesforce'), term('Jira'), term('Confluence'), cased('Alteryx'), term('KNIME'), term('Jupyter'), term('Figma'),
  term('Flask'), term('Django'), term('FastAPI'), cased('React'), term('Vue.js', 'vue(?:\\.js)?'), term('Angular'), term('Node.js', 'node\\.?js'), term('Spring', 'Spring(?! (?:(?:19|20)\\d{2}|semester|term)(?!\\p{L}))', undefined, 'u'), term('REST APIs', 'rest(?:ful)?[- ]apis?', 'apis?|fastapi|flask'), term('GraphQL'), term('Selenium'), term('Playwright'),
  term('machine learning', 'machine[- ]learning|maschinelle[ns]? lernen|ml', 'scikit[- ]learn|sklearn|pytorch|tensorflow|keras|xgboost|deep[- ]learning|neural\\p{L}*|neuronal\\p{L}*'),
  term('deep learning', 'deep[- ]learning', 'pytorch|tensorflow|keras|neural net\\p{L}*|neuronal\\p{L}* netz\\p{L}*|transformers?|cnns?'),
  term('NLP', 'nlp|natural[- ]language[- ]processing|sprachverarbeitung', 'spacy|nltk|hugging ?face|llms?|language models?|sprachmodell\\p{L}*|text ?(?:mining|classification)'), term('computer vision', 'computer[- ]vision|bildverarbeitung', 'opencv|image \\p{L}+|bild\\p{L}+'),
  term('LLMs', 'llms?|large[- ]language[- ]models?', 'langchain|gpt[-\\p{N}.]*|openai|language models?|sprachmodell\\p{L}*'), term('RAG', 'rag|retrieval[- ]augmented[- ]generation', undefined, 'u'), term('MLOps', 'mlops', 'mlflow|kubeflow'), term('CI/CD', 'ci ?/ ?cd', 'github actions|gitlab ci|jenkins|continuous \\p{L}+'),
  term('A/B testing', 'a/b[- ]tests?(?:ing|s)?'), term('ETL', 'etl|elt', 'data pipelines?|datenpipelines?'), term('Scrum', 'scrum'), term('Kanban', 'kanban'),
];

// ---- Text helpers ----

const plain = (text: string) => text.normalize('NFKC').replace(/[‘’‚`´]/g, "'").replace(/[“”„«»]/g, '"').replace(/[‐‑‒–—−]/g, '-').replace(/\s+/g, ' ').trim().toLowerCase();
const abbreviations = /(?:^|[\s(])(?:\p{L}|M\.?\s?Sc|B\.?\s?Sc|Ph\.?\s?D|Dr|Prof|Dipl|Ing|Inc|Ltd|Co|Corp|bzw|ca|inkl|etc|Nr|No|vs|approx|St|e\.\s?g|i\.\s?e|z\.\s?B|u\.\s?a|d\.\s?h|e\.\s?V)\.$/iu;
/** Sentences with their position, without breaking at "M.Sc." or "z. B.". */
function sentences(text: string) {
  const parts: { text: string; start: number }[] = [];
  let start = 0;
  for (const match of text.matchAll(/[.!?](?=\s)|\n/g)) {
    if (match[0] === '.' && (abbreviations.test(text.slice(start, match.index + 1)) || /\d\.$/.test(text.slice(start, match.index + 1)) && /^\s+(?:Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember|Platz|Semester)/.test(text.slice(match.index + 1)))) continue;
    parts.push({ text: text.slice(start, match.index + 1), start }); start = match.index + 1;
  }
  return [...parts, { text: text.slice(start), start }].filter(part => part.text.trim());
}
const isGerman = (text: string) => {
  const count = (pattern: RegExp) => text.match(pattern)?.length ?? 0;
  return count(/\b(?:der|die|das|und|mit|für|von|zur|zum|ich|im|ein|eine[rnms]?|den|dem|bei|auf|als|sowie|mittels|durch|nicht|aus|über)\b|[äöüß]/gi) > count(/\b(?:the|and|with|for|of|to|in|my|at|by|from|using|into|on|as|is|that|which)\b/gi);
};
const factText = (fact: Fact) => [fact.label, fact.value, ...(fact.fields ?? []).flatMap(field => [field.label, field.value]),
  // After a correction by the user the old CV quote may say the opposite, so it no longer proves anything.
  ...(fact.value === fact.originalValue && fact.evidenceValid ? [fact.evidence] : [])].join(' \n ');

// ---- Who a sentence talks about ----

const self = /\b(?:I|[Mm]y|[Mm]yself|[Ii]ch|[Mm]ein(?:e[rnms]?)?)\b/g;
const reader = /\b(?:[Yy]ours?|[Yy]ou|Ihr(?:e[rnms]?)?|Ihnen|Sie|(?:the|this|[Tt]his) (?:role|position|job|posting|team|company|internship|project)|(?:[Dd](?:er|ie|en|as|em)|[Dd]iese[rnms]?) (?:Stelle|Position|Rolle|Ausschreibung|Unternehmen|Team|Praktikum|Projekt))\b/g;
const wish = /\b(?:learn(?:ing)?|interest(?:ed|s|ing)?|curious|eager|keen|excited|motivat\w+|want|would like|look(?:ing)? forward|new to|pick(?:ing)? up|not (?:yet|worked|used)|have not|haven't|never|no (?:\w+ )?experience|lack|gap|lernen|kennen(?:zu)?lernen|einarbeit\w*|einzuarbeiten|interessier\w*|Interesse|neugierig|reizt|begeister\w*|möchte|würde|freue|neu für|noch nicht|noch k\w+|bisher (?:nicht|k\w+)|keine? (?:\w+ )?(?:Erfahrung|Kenntnisse)|fehl(?:t|en))\b/i;
/** Directly before a tool: "no Tableau", "rather than Tableau". */
const denied = /(?:^|[^\p{L}])(?:no|not|without|never|ohne|nicht|kein\p{L}*|rather than|instead of|statt|anstatt|like about)\s+(?!only |nur )(?:\p{L}+\s+)?$/iu;
/** After a tool, in the same clause. */
const later = /(?<!\p{L})(?:(?:is|are|would be) new|(?:ist|wäre) (?:für mich )?neu|würde|möchte|noch n\p{L}+|einarbeiten|einzuarbeiten|lernen|(?:kennen|er)zulernen|nur (?:aus der Theorie|theoretisch)|only (?:from|in) theory|not yet|like to learn|feel familiar)(?!\p{L})/iu;
/** Claims without a nearby "I": "Having worked with dbt, …", "dabei kam dbt zum Einsatz". */
const impliedClaim = /^\s*(?:(?:Having|After) (?:\w+ed|built)|As an? (?:\w+ )?(?:experienced|skilled|seasoned|regular|long-time)|Als (?:erfahrene|versierte|langjährige)[rn]?)\b|\bkam(?:en)?\b.*\bzum Einsatz\b|\bzum Einsatz kam(?:en)?\b/i;
const echoedClaim = /\bso (?:did|do|have) I\b/;
const clauseBreak = /[,;:](?=\s)|\s[–—-]\s|\b(?:but|however|whereas|aber|jedoch|sondern)\b/g;

/** Whether the words at `index` are presented as something the applicant has or did, judged by their clause and the nearest "I" or "you". */
function claimedByApplicant(sentence: string, index: number, company: string) {
  const text = sentence.replaceAll('’', "'"), breaks = [...text.matchAll(clauseBreak)].map(match => match.index);
  const start = breaks.findLast(at => at < index) ?? 0, end = breaks.find(at => at > index) ?? text.length, clause = text.slice(start, end);
  // "dbt and would like to learn Kafka": the wish starts after the "and".
  const rest = text.slice(index, end).split(/\s(?:and|und)\s(?=(?:I|ich|am|bin|would|möchte|würde|have|habe)\s)/)[0];
  if (denied.test(text.slice(0, index)) || later.test(rest)) return false;
  if (echoedClaim.test(text) || impliedClaim.test(clause) && !wish.test(clause)) return true;
  const last = (pattern: RegExp) => [...text.matchAll(pattern)].filter(match => match.index < index).at(-1)?.index ?? -1;
  const mine = last(self), named = company ? text.toLowerCase().lastIndexOf(company.toLowerCase(), index) : -1, yours = Math.max(last(reader), named);
  // "Mit dbt habe ich gearbeitet": the person comes after the tool, but before the next part of the sentence.
  const me = rest.search(new RegExp(self.source)), you = rest.search(new RegExp(reader.source));
  if (me >= 0 && (you < 0 || me < you) && mine < start && yours < start) return !wish.test(clause);
  return mine >= 0 && mine > yours && !wish.test(text.slice(mine, index));
}

const levelWords = '(?:(?:my|own|the|an?|level|niveau|next|certificate|fluent|reach(?:ing)?|get(?:ting)?|becom(?:e|ing)|speak(?:ing)?|to|it|at|of|in|from|[abc][12]|german|english|deutsch\\p{L}*|englisch\\p{L}*|language|skills?|mein\\p{L}*|ein\\p{L}*|das|de[nm]|nächste\\p{L}*|sprach\\p{L}*|derzeit|gerade|aktuell|currently|further|weiter|es|von)[ -]){0,6}';
const levelCourse = '(?:[- ](?:level|niveau|german|english|language|deutsch|sprach))?[- ]?(?:course|class|exam|kurs|prüfung)', attending = '(?<!\\p{L})(?:tak(?:e|ing)|attend(?:ing)?|doing|enrolled|start\\p{L}*|currently|now|next|besuchen?|mache|belege|derzeit|gerade|aktuell|beginn\\p{L}*|nächste\\p{L}*)(?!\\p{L})';
/** A level that is still a goal; "¤" stands for the level. "An C1 arbeite ich" is one, "auf C1-Niveau arbeite ich mit Kunden" is a claim. */
const climbing = new RegExp([
  `(?<!\\p{L})(?:working on|work(?:ing)? towards?|(?<!(?:able|managed) to |after |since |by |having )reach(?:ing)?|(?:aim\\p{L}*|goal|target|ziel) (?:for|at|is|to|ist)|(?:improv|verbesser)\\p{L}* ${levelWords}(?:to|towards?|auf|zu)|prepar\\p{L}+ for|arbeite\\p{L}* ${levelWords}(?:an|am)) ${levelWords}¤`,
  `(?<!\\p{L})(?:arbeite\\p{L}* ${levelWords}auf ${levelWords}¤(?:(?![- ]?niveau)|.* hin(?!\\p{L}))|an ${levelWords}¤(?:[- ]?niveau)? arbeite|auf ${levelWords}¤(?: (?:hin)?arbeite|[- ]?niveau (?:hinarbeite|arbeite.* hin(?!\\p{L}))))`,
  `¤(?:[- ]?niveau)?(?: (?:in|im|auf|deutsch|englisch|bald|bis|nächste\\p{L}*|jahr|sommer|winter|ende|20\\d\\d|zu)){0,6} erreichen(?!\\p{L})`, `${attending}.*¤${levelCourse}`, `¤${levelCourse}.*${attending}`,
].join('|'), 'iu');
const reached = /(?<!\p{L})(?:completed|finished|passed|took|reached|achieved|certified|abgeschlossen|absolviert\p{L}*|bestanden|erreicht|konnte)(?!\p{L})/iu, joined = /[,;:.](?=\s)|\s[–—-]\s|\s(?:and|und|but|aber|while|so)\s/i;
/** Only the words around this level count, so "working on reports" elsewhere in the sentence excuses nothing. */
function isGoal(sentence: string, index: number, level: string) {
  const end = index + level.length, around = `${sentence.slice(Math.max(0, index - 160), index).split(joined).at(-1)}¤${sentence.slice(end, end + 100).split(joined)[0]}`;
  return climbing.test(around) && !reached.test(around);
}
const aboutPosting = /\b(?:role|position|posting|job|vacancy|Stelle|Rolle|Ausschreibung)\b|\b(?:ask|requir|need|want|look(?:ing)? for|expect|list|request|verlang|forder|gefordert|such|erwart|wünsch|gewünscht|brauch|voraus|benötig)\w*/i;

// ---- Numbers ----

const numberWords: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, twenty: 20, fifty: 50, hundred: 100, zwei: 2, drei: 3, vier: 4, fünf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10, elf: 11, zwölf: 12, zwanzig: 20, fünfzig: 50, hundert: 100 };
const units: [string, RegExp][] = [['year', /^(?:years?|yrs?|jahr\p{L}*|jährig\p{L}*)$/iu], ['month', /^(?:months?|monat\p{L}*|monatig\p{L}*)$/iu], ['week', /^(?:weeks?|wochen?|wöchig\p{L}*)$/iu]];
const counted = /^(?:years?|months?|weeks?|people|persons?|students?|customers?|clients?|users?|projects?|teams?|members?|dashboards?|models?|reports?|jahr\p{L}*|monat\p{L}*|wochen?|personen|menschen|studierende\p{L}*|kund\p{L}*|nutzer\p{L}*|projekt\p{L}*|teams?|mitglied\p{L}*|mitarbeit\p{L}*|modell\p{L}*|berichte\p{L}*)$/iu;
type Quantity = { value: string; unit: string; index: number; quote: string };

function quantities(text: string): Quantity[] {
  const found: Quantity[] = [];
  const digits = /(?<![\p{L}\p{N}_./-]|\p{L}[- ]?#)(\d+(?:[.,'’\u00a0\u202f ]\d{3})+(?!\d)(?:[.,]\d{1,2})?|\d+(?:[.,]\d+)?)(\s?(?:%|percent\b|per cent\b|prozent\p{L}*)|\s?(?:k|K)\b(?!-)|\s(?:thousand|million|billion|Tausend|Millionen|Milliarden|Mio\.?|Mrd\.?)(?!\p{L}))?(\+)?[ \u00a0-]?(\p{L}+)?/giu;
  // A range such as "2022–2024", "03/2023" or "10-15" has a second number that the lookbehind above would skip.
  const spaced = text.replace(/(?<=\d)[–—\/-](?=\d)/g, ' ').replace(/(?<=\d)\.(?=(?:19|20)\d{2}\b)/g, ' ');
  for (const match of spaced.matchAll(digits)) {
    const [whole, raw, suffix = '', , next = ''] = match;
    if (!suffix && next && whole.endsWith(next) && !/[\s\u00a0-]/.test(whole.at(-next.length - 1)!) && whole.at(-next.length - 1) !== '+') continue;
    // "2022 2024" comes from a range, not from a number with a thousands space.
    const groups = /^\d{1,3}(?:([.,'’\u00a0\u202f ])\d{3})(?:\1\d{3})*(?:[.,]\d{1,2})?$/.test(raw);
    if (!groups && /[\s\u00a0\u202f]/.test(raw)) { for (const part of raw.split(/\s/)) found.push({ value: String(Number(part)), unit: '', index: match.index, quote: part }); continue; }
    const decimal = groups ? raw.match(/^(.*\d{3})[.,](\d{1,2})$/) : raw.match(/^(\d+)[.,](\d+)$/);
    const amount = Number(decimal ? `${decimal[1].replace(/\D/g, '')}.${decimal[2]}` : raw.replace(/\D/g, ''));
    const scale = /^\s?k$/i.test(suffix) || /thousand|tausend/i.test(suffix) ? 1e3 : /million\b|millionen|mio/i.test(suffix) ? 1e6 : /billion|milliarden|mrd/i.test(suffix) ? 1e9 : 1;
    const unit = /%|per ?cent|prozent/i.test(suffix) ? '%' : units.find(([, pattern]) => pattern.test(next))?.[0] ?? '';
    const length = raw.length + suffix.length + (match[3]?.length ?? 0) + (unit && unit !== '%' ? whole.length - raw.length - suffix.length - (match[3]?.length ?? 0) : 0);
    // "2023/24" names the year 2024.
    const century = /^\d{2}$/.test(raw) && !suffix && text.slice(0, match.index).match(/\b(19|20)\d{2}\s?[\/–—-]\s?$/)?.[1];
    found.push({ value: century ? century + raw : String(amount * scale), unit, index: match.index, quote: text.slice(match.index, match.index + length).trim() });
  }
  for (const match of text.matchAll(new RegExp(`${before}(${Object.keys(numberWords).join('|')})(jährig\\p{L}*|monatig\\p{L}*|wöchig\\p{L}*|(?:[ -]\\p{L}+)?[ -]\\p{L}+)`, 'giu'))) {
    const noun = match[2].trim().split(/[ -]+/).filter(Boolean), last = noun.findIndex(word => counted.test(word) || units.some(([, pattern]) => pattern.test(word)));
    if (last < 0) continue;
    found.push({ value: String(numberWords[match[1].toLowerCase()]), unit: units.find(([, pattern]) => pattern.test(noun[last]))?.[0] ?? '', index: match.index, quote: match[0].slice(0, match[0].indexOf(noun[last]) + noun[last].length) });
  }
  // In "from 18 to 11 percent" the sign after the second number belongs to both.
  for (const match of text.matchAll(/(?<![\p{L}\p{N}])(?:(?:from|between|von|zwischen)\s+(\d+(?:[.,]\d+)?)\s*(?:to|and|auf|bis|und)|(\d+(?:[.,]\d+)?)\s*[–—-])\s*\d+(?:[.,]\d+)?\s?(?:%|percent\b|per cent\b|prozent)/giu)) {
    const at = match.index + match[0].search(/\d/), first = found.find(item => item.index === at);
    if (first && !first.unit) first.unit = '%';
  }
  return found;
}
/** How long the jobs in the facts lasted, give or take a month, so "18 months" is proven by "03/2023 – 08/2024". */
function durationKeys(facts: Fact[]) {
  const now = new Date();
  return facts.filter(fact => fact.category === 'experience').flatMap(fact => periods(factText(fact))).flatMap(({ from, to = { year: now.getFullYear(), month: now.getMonth() + 1 } }) => {
    if (!from.month || !to.month) return to.year > from.year ? [`${to.year - from.year}:year`] : [];
    const months = (to.year - from.year) * 12 + to.month - from.month + 1;
    return [months - 1, months, months + 1].map(count => `${count}:month`).concat(months > 10 ? [`${Math.floor((months + 1) / 12)}:year`, `${Math.round(months / 6) / 2}:year`] : []);
  });
}
const numberKeys = (text: string) => {
  const keys = new Set<string>();
  for (const { value, unit } of quantities(text)) { keys.add(`${value}:${unit}`); if (unit !== '%') keys.add(`${value}:`); }
  for (const match of text.matchAll(new RegExp(`${before}(${Object.keys(numberWords).join('|')})(?!\\p{L})`, 'giu'))) keys.add(`${numberWords[match[1].toLowerCase()]}:`);
  return keys;
};

// ---- Languages and degrees ----

const languageNames: [string, RegExp][] = [['German', /german|deutsch/i], ['English', /engli(?:sh|sch)/i], ['French', /french|französisch/i], ['Spanish', /spani(?:sh|sch)/i], ['Italian', /italian|italienisch/i], ['Persian', /persian|farsi|persisch/i], ['Arabic', /arabi(?:c|sch)/i], ['Turkish', /turkish|türkisch/i], ['Russian', /russi(?:an|sch)/i], ['Ukrainian', /ukrain(?:ian|isch)/i], ['Polish', /polish|polnisch/i], ['Chinese', /chinese|mandarin|chinesisch/i], ['Hindi', /hindi/i], ['Dutch', /dutch|niederländisch/i], ['Portuguese', /portugu(?:ese|iesisch)/i]];
const languageSource = languageNames.map(([, pattern]) => pattern.source).join('|');
const levelPattern = /(?<![\p{L}\p{N}])(?:[ABC][12]|native|mother tongue|mutter\p{L}*|fluent(?:ly)?|fließend\p{L}*|verhandlungssicher\p{L}*|proficient|bilingual|zweisprachig\p{L}*)(?![\p{L}\p{N}])/giu;
const levelRank = (level: string) => /^[abc][12]$/i.test(level) ? 'a1a2b1b2c1c2'.indexOf(level.toLowerCase()) / 2 + 1 : /native|mother|mutter|bilingual|zweisprachig/i.test(level) ? 7 : 5;

function languageLevels(text: string) {
  return [...text.matchAll(levelPattern)].map(match => {
    const from = Math.max(0, match.index - 45), near = [...text.slice(from, match.index + match[0].length + 45).matchAll(new RegExp(languageSource, 'gi'))].map(item => {
      const start = from + item.index, end = start + item[0].length, between = text.slice(Math.min(end, match.index + match[0].length), Math.max(start, match.index));
      return { name: languageNames.find(([, pattern]) => pattern.test(item[0]))![0], start, end, distance: between.length + (/[;.\n]/.test(between) ? 100 : /,/.test(between) ? 60 : 0) };
    }).filter(item => item.distance < 100).sort((left, right) => left.distance - right.distance)[0];
    const start = Math.min(near?.start ?? match.index, match.index), end = Math.max(near?.end ?? 0, match.index + match[0].length);
    return { language: near?.name, level: match[0], exact: /^[abc][12]$/i.test(match[0]), rank: levelRank(match[0]), index: match.index, quote: text.slice(start, end) };
  });
}

/** Written strictly, so "master data" or a "Scrum Master" is no degree. */
const degreeNames: [string, RegExp, RegExp][] = [
  ["Master's", /(?<!Scrum )\bMaster['’]?s\b|\bmaster['’]?s degree|(?<!Scrum )\bMaster(?= (?:of|in|degree|thesis|student|graduate)\b)|(?<=\b(?:einen|den|meine[nm]) )Master\b|\bMaster(?:studium|abschluss|arbeit|student|absolvent|titel|grad)\p{L}*|\bM\.?\s?(?:Sc|Eng)\b\.?/gu, /\bmaster(?!ed|ing|y| data)|\bM\.?\s?(?:Sc|Eng|A)\b|magister|diplom|MBA/i],
  ["Bachelor's", /\bBachelor\p{L}*(?:['’]s)?|\bB\.?\s?(?:Sc|Eng)\b\.?/gu, /bachelor|\bB\.?\s?(?:Sc|Eng|A)\b/i],
  ['PhD', /\bPh\.?\s?D\b\.?|\b[Dd]octora(?:te|l)\b|\bDoktor(?:titel|grad|arbeit|and(?:in)?)?\b|\bpromoviert\b|\bPromotion\b/gu, /\bph\.?\s?d\b|doctora|doktor|promo(?:tion|vier)|\bDr\./i],
  ['MBA', /\bMBA\b/gu, /\bMBA\b/i],
];
const ownsDegree = /(?:\b(?:I|and|ich)\b[^.;,]{0,25}\b(?:hold|have|earned|completed|finished|obtained|received|gained|did|habe|besitze|bin)\s+|\b(?:habe|besitze|bin) ich\s+)(?:\p{L}+\s+){0,5}$|\b(?:during|since|through|completed|finished|defended|während|in|seit|nach) (?:my|meine[rmnsr]?)\s+(?:\p{L}+\s+)?$|\b(?:with|mit) (?:an?|my|eine[mr]?|meine[mr]?)\s+(?:\p{L}+\s+)?$|\bas an?\s+(?:\p{L}+\s+)?$|\bals\s+(?:\p{L}+\s+)?$/iu;
const otherDegreeUse = /^['’s\s-]*(?:positions?|program\w*|applications?|opportunit\w*|projects?|roles?|students|studierende\w*|stelle\w*|supervisors?|courses?|seminars?|studiengang\w*)\b/i;
const future = /\b(?:will|would|could|plan\w*|hope|aim\w*|start\w*|begin\w*|pursu\w*|apply\w*|next|werde|würde|möchte|könnte|plane|beginne\w*|starte\w*|anstrebe|strebe|bewerbe)\b/i;

// ---- Responsibility and awards ----

const people = '(?:teams?|people|staff|budgets?|departments?|divisions?|groups?|employees|colleagues|students|abteilung\\p{L}*|budgets?|mitarbeit\\p{L}*|personal|gruppe\\p{L}*|bereich\\p{L}*)';
/** Words that raise a role, with the words of a source that support them. */
const upgrades: { pattern: RegExp; proof: RegExp; problem: string }[] = [
  {
    pattern: new RegExp(`(?<!\\p{L})(?:(?<!(?:was|were|been|is|are|being) )(?:led|supervised|headed)(?! (?:to|by|me|us)(?!\\p{L}))|I (?:currently |also )?lead(?! to)|managed(?= (?:\\p{L}+ ){0,3}${people}(?!\\p{L}))|(?:responsible for|in charge of|verantwortlich für)(?= (?:\\p{L}+ ){0,3}${people}(?!\\p{L}))|geleitet|leitete|(?:(?<!who )(?:was|am|became)|(?<!\\p{L})as) (?:the |an? )?(?:head|director|leader) of|directed(?= (?:the|an?|our|its) (?:\\p{L}+ ){0,2}${people}(?!\\p{L}))|(?:war|bin|als) (?:ich )?(?:die |der )?\\p{L}*leiter(?:in)?|leite(?![^.;]* (?:ab|her|weiter)(?!\\p{L}))|(?:[Tt]eam|[Aa]bteilung|[Gg]ruppe)(?: \\p{L}+){0,3} geführt|verantwortete?t?)(?!\\p{L})|^\\W*(?:Leading|Head of|Leitung (?=de[sr]|eine[rs]|von))(?!\\p{L})`, 'giu'),
    proof: /(?<!\p{L})(?:led|lead(?:ing|er|ership)?|head(?:ed|ing)?|manag(?:ed?|es|ing|ement|er)|supervis\p{L}+|responsib\p{L}+|in charge|direct(?:ed|or|ing)|geleitet|\p{L}*leiter\p{L}*|leit(?:e|ete|eten|ung|end)|(?:team|projekt|abteilungs|gruppen)leit\p{L}+|geführt|führ(?:te|ung)|verantwort\p{L}+)(?!\p{L})/iu, problem: 'says more than the profile facts behind this text',
  },
  {
    pattern: /(?<!\p{L})(?:won(?!['’]t)|(?:was|were|been) awarded|(?:wurde|worden|bin)(?= [^.;]{0,60}ausgezeichnet(?!\p{L}))|(?:Preis|Wettbewerb|Hackathon|Auszeichnung|Award)\p{L}*(?= [^.;]{0,40}(?:gewonnen|erhalten)))(?!\p{L})/giu,
    proof: /(?<!\p{L})(?:won|win(?:ner)?|award\p{L}*|prize|place|scholarship|gewonnen|gewann|\p{L}*preis\p{L}*|ausgezeichnet|auszeichnung\p{L}*|platz|sieger\p{L}*|\p{L}*stipendi\p{L}*)(?!\p{L})/iu, problem: 'names a success that the profile facts behind this text do not show',
  },
];
/** "My supervisor managed …" and "my reports led …" are about somebody or something else. */
const someoneElse = /(?<!\p{L})my (?:\p{L}+ ){1,2}$|(?<!\p{L})(?:my|our|the|mein\p{L}*|unser\p{L}*|der|die) (?:\p{L}+ )?(?:manager|professor\p{L}*|supervisor|boss|team|colleagues?|chef\p{L}*|betreuer\p{L}*|kolleg\p{L}*|vorgesetzte\p{L}*)\s+$/iu;

const degrees: [string, RegExp][] = [["Master's", /\bmaster(?!ed|ing|y)\p{L}*(?:['’]s)?|\bM\.?\s?Sc\b\.?|\bM\.?\s?Eng\b\.?/giu], ["Bachelor's", /\bbachelor\p{L}*(?:['’]s)?|\bB\.?\s?Sc\b\.?|\bB\.?\s?Eng\b\.?/giu], ['PhD', /\bPh\.?\s?D\b\.?|\bdoctorate\b|\bdoctoral\b|\bpromotion\b/giu]];
const ongoing = /in progress|ongoing|current(?:ly)?|studying|present|expected|not (?:yet )?(?:completed|finished)|laufend|heute|derzeit|voraussichtlich|noch nicht|studiere/i;
const finished = /\b(?:completed|finished|graduated|earned|obtained|received|awarded|graduate|holder|degree holder|(?:I|and) (?:hold|have) (?:a|an|the)|holding (?:a|an|the)|with a|abgeschlossen\w*|absolviert\w*|erworben\w*|erhalten|Absolvent\w*|abschluss)\b/giu;
const notFinished = /\b(?:will|expect\w*|once|until|before|not yet|partly|pursuing|working towards?|voraussichtlich\w*|werde|sobald|bis|noch nicht|nach (?:dem )?Abschluss|teilweise|angestrebt\w*)\b/i;

function openDegrees(facts: Fact[]) {
  const education = facts.filter(fact => fact.category === 'education' || fact.origin === 'confirmation' || fact.category === 'answer');
  return degrees.filter(([, pattern]) => {
    const named = education.filter(fact => `${fact.label} ${fact.value}`.match(pattern));
    const open = named.filter(fact => ongoing.test([fact.value, ...(fact.fields ?? []).map(field => field.value)].join(' ')));
    // With a second, finished degree of the same kind the text may mean that one.
    return open.length > 0 && !named.some(fact => !open.includes(fact) && /completed|graduated|abgeschlossen|\b(?:19|20)\d{2}\s*[–—-]\s*(?:\d{1,2}[.\/])?(?:19|20)\d{2}/i.test(factText(fact)));
  });
}

// ---- Names ----

const legalForm = '(?:GmbH|AG|SE|KGaA|KG|UG|e\\.\\s?V\\.|Inc\\.?|Ltd\\.?|LLC|Corp\\.?|S\\.A\\.|B\\.V\\.|plc)';
const commonNames = new Set(('a1 a2 b1 b2 c1 c2 i ai ki it cv csv ceo cto cfo b2b b2c gdpr dsgvo roi covid gmbh ag se kg ug ok pdf api apis kpi kpis hr ui ux eu uk us usa de en id faq qa msc bsc ma ba phd mba m.sc b.sc ects gpa ' +
  'january february march april may june july august september october november december monday tuesday wednesday thursday friday saturday sunday ' +
  'german english french spanish italian persian arabic turkish germany europe european international master masters bachelor bachelors university thesis working student internship intern ' +
  'spring summer autumn fall winter dax iphone linkedin github readme kpis csv json html data science scientist engineer engineering analyst analytics analysis computer artificial intelligence business machine learning software developer mr mrs ms dr prof').split(' '));
const greetingWords = new Set(('dear hello hi hey good morning day sir madam or and hiring recruiting recruitment talent acquisition people human resources hr team manager managers committee ms mr mrs mx dr prof professor the to whom it may concern all everyone ' +
  'sehr geehrte geehrter geehrtes geehrten damen und herren herr frau liebe lieber liebes hallo guten tag moin team vom von der des personal personalabteilung recruitingteam personalteam an das zusammen').split(' '));
const shaped = /(?<![\p{L}\p{N}.@/-])(?:\p{Lu}\p{Ll}+\p{Lu}\p{L}*|\p{Ll}+\p{Lu}\p{L}+|\p{Lu}{2,6}\d{0,2}s?|\p{L}{2,}\.(?:js|ai|io))(?![\p{L}\p{N}])/gu;
const companyCore = (company: string) => company.replace(new RegExp(`[,\\s]*(?<!\\p{L})(?:${legalForm}|& Co\\.?)(?!\\p{L})`, 'gu'), '').replace(/\(.*?\)/g, '').replace(/\s+/g, ' ').trim();

/** German writes every noun with a capital letter, so only a word right after "bei" counts, and only without the form of a normal noun. */
const germanEmployer = /(?<!\p{L})[Bb]ei(?:m| der| dem| den)? ((?:Deutsche|Bayerische|Technische|Österreichische|Schweizer|Erste|Neue|Nord\p{Ll}+|Süd\p{Ll}+)[nrs]? \p{Lu}[\p{L}-]+|(?<=ei )\p{Lu}[\p{L}\p{N}&-]*(?: \p{Lu}[\p{L}\p{N}&-]*){0,2})/gu;
const plainNoun = /(?:en|ern|eln|ung|keit|heit|ion|arbeit|schaft|tät|ment|ing|se|nis|tum|ik|[Pp]flege|[Ss]uche|[Ff]rage|gabe|nahme|[Aa]nalyse|[Rr]echerche|[Kk]ontrolle|[Hh]ilfe|schluss|[Mm]odell|ur|(?<!Vatten)[Ff]all|[Zz]ug|[Pp]lan|[Ll]auf|[Tt]est|[Kk]auf|[Bb]au|satz|trag|gang|[Ww]echsel|[Pp]rozess|[Bb]ericht|[Ss]ervice|[Tt]ransfer)$|^(?:Ihr\p{L}*|Sie|Frau|Herrn?|Prof|Dr|Bedarf|Interesse|Beginn|Start|Ende|Abgabe|Projekt\p{L}*|Kund\p{L}*|Team\p{L}*|Einsatz|Umgang|Aufbau|Entwurf|Betrieb|Verkauf|Einkauf|Kontakt|Rückfragen?|Export|Import|Support|Problem\p{L}*|Zeitdruck|Stress|Tests?|Reviews?|Workshops?|Meetings?|Events?|Reports?|Dashboards?|Releases?|Audits?)$/u;
/** "Unterstützung bei Kundentagen" is standard CV wording, so an unknown word there is only a question to the user. */
const helping = /(?<!\p{L})(?:unterstütz\p{L}*|\p{L}{0,20}hilfe|helfe\p{L}*|half\p{L}*|geholfen|mitarbeit|mitwirkung|mitgewirkt)(?: \p{L}+){0,3} $/iu;
const closingWords = new Set(('kind best warm warmest regards wishes sincerely yours faithfully truly respectfully thank you many thanks with and mit freundlichen freundliche freundlichem grüßen grüßen grüsse grüße gruß gruss herzliche herzlichen beste besten viele vielen dank und aus nach').split(' '));
/** For statements that may well be true but need the user, not a repair. */
export const unconfirmed = 'Your profile does not say this. Check that it is true.';

// ---- Check ----

/** Rule-based checks. They look only for things that can be proven or disproven from the supplied texts. */
export function checkDraft(options: { cvEdits: CvEdit[]; letter: Draft['letter']; facts: Fact[]; job: JobText; userEdited?: boolean }): DraftIssue[] {
  const { cvEdits, letter, job, userEdited } = options;
  const facts = options.facts.filter(fact => fact.status === 'accepted'), ids = new Set(facts.map(fact => fact.id));
  const profile = facts.map(factText).join(' \n '), posting = [job.title, job.company, job.location, job.description].join(' \n ');
  const company = companyCore(job.company), issues: DraftIssue[] = [];
  const report = (where: string, quote: string, problem: string) => {
    if (!issues.some(issue => issue.where === where && issue.problem === problem && issue.quote === quote)) issues.push({ where, quote: quote.slice(0, 300), problem, by: 'code' });
  };
  // A house or phone number must not prove a number in the text.
  const profileNumbers = new Set([...numberKeys(redactContact(facts.filter(fact => fact.category !== 'identity' || permitLabel.test(fact.label)).map(factText).join(' \n '))), ...durationKeys(facts)]), postingNumbers = numberKeys(posting), profileLevels = languageLevels(profile), open = openDegrees(facts);
  const everything = [profile, posting, ...cvEdits.map(edit => edit.original), ...cvEdits.map(edit => edit.text), ...letter.paragraphs.map(item => item.text)].join(' \n ');
  // A word that also appears without its capital letter is a normal word, not a name.
  const lowercase = new Set(everything.match(/(?<![\p{L}\p{N}])\p{Ll}[\p{L}\p{N}]*/gu));
  const known = (term: Term, text: string) => term.pattern.test(text) || !!term.impliedBy?.test(text) || new RegExp(term.pattern.source, 'iu').test(text) && term.name.length > 1;
  const has = (text: string, name: string) => new RegExp(`${before}${plain(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'iu').test(plain(text));

  const placeholders = (where: string, text: string, original = '') => {
    for (const [match] of text.matchAll(/\[[^\]\n]{1,60}\]|\{\{?[^}\n]{1,60}\}?\}|<\p{L}[^>\n]{0,40}>|\b(?:XX+|TODO|TBD|Lorem ipsum)\b|_{3,}/gu)) if (!original.includes(match)) report(where, match, 'This is a placeholder. Replace it with the real text or delete it.');
  };
  /** `strict`: a short line such as the subject, where every claim is about the applicant and only `allowed` words come from the posting. */
  const checkText = (where: string, text: string, { original, german, factIds = [], strict }: { original?: string; german: boolean; factIds?: string[]; strict?: boolean }) => {
    const inCv = original !== undefined, own = `${profile} \n ${original ?? ''}${strict ? ` \n ${job.title} \n ${job.company}` : ''}`;
    // Any fact id proves that a paragraph has a source; a bigger role must be in one of the facts it names.
    const cited = facts.filter(fact => factIds.includes(fact.id)), source = `${(userEdited || !cited.length ? facts : cited).map(factText).join(' \n ')} \n ${original ?? ''}`;
    const originalNumbers = numberKeys(original ?? ''), parts = sentences(text), handled = new Set<string>();
    for (const part of parts) {
      for (const { value, unit, index, quote } of quantities(part.text)) {
        const key = `${value}:${unit}`;
        if (profileNumbers.has(key) || originalNumbers.has(key)) continue;
        // Numbers about the company may come from the posting; numbers about the applicant may not.
        if (!inCv && postingNumbers.has(key) && (strict ? !unit : !claimedByApplicant(part.text, index, company))) continue;
        if (!inCv && (postingNumbers.has(key) && /^\S+\s?-?(?:hours?|hrs|h|Stunden|Std|Wochenstunden)(?!\p{L})/iu.test(part.text.slice(index)) || /^20\d{2}$/.test(value) && Number(value) >= new Date().getFullYear() && Number(value) < new Date().getFullYear() + 8)) { report(where, quote, unconfirmed); continue; }
        report(where, quote, !inCv && !postingNumbers.has(key) ? `“${quote}” is not in your profile and not in the posting. Correct it or remove it.` : `“${quote}” is not in your profile. Correct it or remove it.`);
      }
      const claims = (index: number) => inCv || strict || claimedByApplicant(part.text, index, company);
      for (const item of terms) {
        const matches = [...part.text.matchAll(new RegExp(item.pattern, `${item.pattern.flags}g`))], match = matches.find(found => claims(found.index)) ?? matches[0];
        if (!match || known(item, own)) continue;
        for (const piece of [match[0], ...match[0].split(/[^\p{L}\p{N}]+/u)]) handled.add(piece.toLowerCase());
        const inPosting = !inCv && known(item, posting);
        if (inPosting && !claims(match.index)) continue;
        if (!inCv && !inPosting && wish.test(part.text)) continue;
        report(where, match[0], inPosting ? `The posting asks for ${match[0]}, but it is not in your profile. Do not present it as your own skill.` : `${match[0]} is not in your profile. Remove it, or add it to your profile if it is true.`);
      }
      for (const { language, level, exact, rank, index, quote } of languageLevels(part.text)) {
        // "German C1 and English C1 let me …" has no "I" before it; "C1 is required" is about the job.
        if (!claims(index) && !(language && exact && !aboutPosting.test(part.text) && !wish.test(part.text))) continue;
        if (!inCv && isGoal(part.text, index, level)) continue;
        const same = [...profileLevels, ...languageLevels(original ?? '')].filter(item => !language || item.language === language);
        if (exact ? same.some(item => item.exact && item.level.toLowerCase() === level.toLowerCase()) : same.some(item => item.rank >= rank)) continue;
        // "proficient in Python" is no language level.
        if (!language && !exact) continue;
        report(where, quote, same.length ? `Your profile gives another level for ${language ?? 'this language'} (${same[0].level}).` : `Your profile gives no such level${language ? ` for ${language}` : ''}.`);
      }
      for (const [name, pattern] of open) {
        for (const done of part.text.matchAll(finished)) {
          const nearest = degrees.flatMap(([degree, other]) => [...part.text.matchAll(other)].map(match => ({ degree, match, distance: match.index > done.index ? match.index - done.index - done[0].length : done.index - match.index - match[0].length })))
            .filter(item => item.distance >= -8 && item.distance <= 45 && !/[;:]/.test(part.text.slice(Math.min(done.index, item.match.index), Math.max(done.index, item.match.index)))).sort((left, right) => left.distance - right.distance)[0];
          if (nearest?.degree !== name || notFinished.test(part.text) || !part.text.match(pattern)) continue;
          // "with a Master's thesis on …" and "with a Master's student" name something else than a finished degree.
          if (/^['’s\s-]*(?:thesis|student|program\w*|studies|project|course\w*|arbeit|studium|studierende\w*)/i.test(part.text.slice(nearest.match.index + nearest.match[0].length)) && /^(?:with a|and have a|i have a|have a)/i.test(done[0])) continue;
          const start = Math.min(done.index, nearest.match.index), end = Math.max(done.index + done[0].length, nearest.match.index + nearest.match[0].length);
          report(where, part.text.slice(start, end), `This sounds as if your ${name} degree is finished. Your profile says you are still studying.`);
        }
      }
      for (const [name, pattern, proof] of degreeNames) {
        if (proof.test(own)) continue;
        const match = [...part.text.matchAll(pattern)].find(found => !otherDegreeUse.test(part.text.slice(found.index + found[0].length))
          && (inCv || strict || (found[0] === 'promoviert' || ownsDegree.test(part.text.slice(0, found.index))) && !future.test(part.text) && claims(found.index)));
        if (match) report(where, match[0], `Your profile does not name a ${name} degree. Remove it, or add it to your profile if it is true.`);
      }
      for (const { pattern, proof, problem } of upgrades) {
        if (proof.test(source)) continue;
        const match = [...part.text.matchAll(pattern)].find(found => claims(found.index + (/^I /.test(found[0]) ? 2 : 0)) && !someoneElse.test(part.text.slice(0, found.index)));
        if (match) report(where, match[0].trim(), `“${match[0].trim()}” ${problem}. Use the words of your profile.`);
      }
      const names = new Map<string, number>();
      for (const match of part.text.matchAll(shaped)) if (!/In(?:nen)?$/.test(match[0])) names.set(match[0], match.index);
      for (const match of part.text.matchAll(new RegExp(`(?:\\p{Lu}[\\p{L}\\p{N}&-]{0,40}\\s){1,3}${legalForm}(?!\\p{L})`, 'gu'))) names.set(match[0], match.index);
      const add = (pattern: RegExp) => { for (const match of part.text.matchAll(pattern)) names.set((match[1] ?? match[0]).replace(/['’]s$/, ''), match.index); };
      add(/(?<!\p{L})[Ee]x-(\p{Lu}\p{L}+)/gu);
      if (german) { for (const match of part.text.matchAll(germanEmployer)) if (!match[1].split(' ').some((word, at) => plainNoun.test(word) && !(at === 0 && match[1].includes(' ')))) names.set(match[1], match.index); }
      else {
        // In a heading every longer word has a capital letter, and a subject is mostly a job title, so there only a word after "at" or "from" is a name.
        // In a sentence the first word, "I" and known words do not count.
        const tokens = part.text.match(/\p{L}[\p{L}'’-]*/gu) ?? [], heading = strict || tokens.length > 2 && !tokens.some(word => /^\p{Ll}{4,}/u.test(word) && !/^(?:with|from|into|over|under|through|using)$/.test(word));
        const inner = tokens.slice(1).filter(word => word !== 'I' && !(/^\p{Lu}/u.test(word) && has(own, word))), capitals = inner.filter(word => /^\p{Lu}/u.test(word)).length;
        if (heading) add(/(?<!\p{L})(?:at|from) (\p{Lu}[\p{L}\p{N}]*)/gu);
        else if (capitals <= Math.max(3, inner.length * 0.5)) add(/(?<=[\p{L}\p{N},)]["”’]?\s)\p{Lu}[\p{L}\p{N}]*(?:[-'’]\p{L}+)*/gu);
      }
      for (const [name, index] of names) {
        const key = name.toLowerCase(), pieces = key.split(/[-\s]/);
        if (handled.has(key) || pieces.every(piece => commonNames.has(piece) || commonNames.has(piece.replace(/['’]?s$/, '')) || lowercase.has(piece) || handled.has(piece)) || pieces.some(piece => handled.has(piece))) continue;
        // "bei der Deutschen Bahn" is the "Deutsche Bahn" of the profile.
        const base = name.replace(/^(\p{L}+e)[nrs] /u, '$1 ');
        if (has(own, name) || has(own, base) || has(own, name.replace(/s$/, '')) || terms.some(item => item.pattern.test(name) && known(item, own))) continue;
        if (!inCv && (has(posting, name) || has(posting, base) || has(posting, name.replace(/s$/, '')))) {
          // A person, city or product from the posting is fine; an all-capitals or mixed-case name may be a tool the applicant never used.
          if (new RegExp(`^(?:${shaped.source.replace(/^\(\?<!.*?\)/, '')})$`, 'u').test(name) && claims(index) && /\b(?:used?|using|experience (?:with|in)|skills? in|knowledge of|worked with|built with|genutzt|Erfahrung(?:en)? (?:mit|in)|Kenntnisse in|gearbeitet)\b/.test(part.text)) report(where, name, `The posting mentions ${name}, but it is not in your profile. Do not present it as your own experience.`);
          continue;
        }
        report(where, name, german && !name.includes(' ') && /^bei /i.test(part.text.slice(index)) && helping.test(part.text.slice(Math.max(0, index - 80), index)) ? unconfirmed : inCv ? `“${name}” is not in your profile. Check it or remove it.` : `“${name}” is not in your profile and not in the posting. Check that this name is right.`);
      }
    }
    // Seven words in a row are a copy, not a coincidence.
    if (inCv) {
      const list = [...text.matchAll(/[\p{L}\p{N}]+/gu)], joined = ` ${plain(posting).match(/[\p{L}\p{N}]+/gu)?.join(' ') ?? ''} `, mine = ` ${plain(own).match(/[\p{L}\p{N}]+/gu)?.join(' ') ?? ''} `;
      for (let start = 0; start + 7 <= list.length; start++) {
        const run = ` ${list.slice(start, start + 7).map(match => plain(match[0])).join(' ')} `;
        if (joined.includes(run) && !mine.includes(run)) { report(where, text.slice(list[start].index, list[start + 6].index + list[start + 6][0].length), 'These words are copied from the posting. Describe your own work instead.'); break; }
      }
    }
  };

  for (const edit of cvEdits) {
    const where = `cv:${edit.paragraph}`, before = periods(edit.original), now = new Set(periods(edit.text).map(period => period.key));
    if (edit.action === 'remove') {
      if (before.length && !userEdited) report(where, '', `This removes a line with the period “${before[0].text}”. Check that you want to leave it out.`);
      continue;
    }
    placeholders(where, edit.text, edit.original);
    checkText(where, edit.text, { original: edit.original, german: isGerman(`${edit.text} ${edit.original}`), factIds: edit.factIds });
    if (before.length && (now.size !== new Set(before.map(period => period.key)).size || before.some(period => !now.has(period.key)))) report(where, periods(edit.text).find(period => !before.some(item => item.key === period.key))?.text ?? '', `Your CV gives the period “${before.map(period => period.text).join('”, “')}” here. Keep it as it is.`);
    if (!userEdited && !edit.factIds.some(id => ids.has(id))) report(where, edit.text, 'Karva could not link this change to a confirmed fact in your profile. Check that it is true.');
  }

  const german = isGerman(letter.paragraphs.map(item => item.text).join(' '));
  for (const [where, text] of [['letter:subject', letter.subject], ['letter:greeting', letter.greeting], ['letter:closing', letter.closing]] as const) placeholders(where, text);
  checkText('letter:subject', letter.subject, { german, strict: true });
  const digits = letter.greeting.match(/\S*\d\S*/)?.[0];
  if (digits && !has(posting, digits)) report('letter:greeting', digits, 'A greeting needs no number. Remove it.');
  // The closing is only a phrase; the user may add a sentence, but no claim may hide here.
  const ending = letter.closing.replace(/\[[^\]\n]*\]/g, ''), wordsOfEnding = ending.match(/[\p{L}\p{N}.]*[\p{L}\p{N}]/gu) ?? [];
  if (/\d/.test(ending) || !userEdited && (wordsOfEnding.length > 6 || wordsOfEnding.some(word => /^\p{Lu}/u.test(word) && !closingWords.has(word.toLowerCase()) && !has(profile, word)))
    || open.some(([, pattern]) => ending.match(pattern)) || degreeNames.some(([, pattern, proof]) => ending.match(pattern) && !proof.test(profile)) || terms.some(item => item.pattern.test(ending) && !known(item, profile))) report('letter:closing', letter.closing.trim(), 'The closing should only be a short phrase such as “Kind regards”. Remove the rest.');
  letter.paragraphs.forEach((paragraph, index) => {
    const where = `letter:${index}`;
    placeholders(where, paragraph.text);
    checkText(where, paragraph.text, { german: german || isGerman(paragraph.text), factIds: paragraph.factIds });
    const quote = paragraph.postingQuote.trim().replace(/^["“„']+|["”“'.…]+$/g, '');
    if (quote && !plain(posting).includes(plain(quote))) report(where, paragraph.postingQuote.trim(), 'These words are not in the posting. Check that this paragraph describes the job correctly.');
    if (userEdited) return;
    const valid = paragraph.factIds.some(id => ids.has(id));
    if (paragraph.factIds.some(id => !ids.has(id)) || !valid && /\b(?:I (?:have|worked|built|developed|used|led|created|analysed|analyzed|designed|gained)|my (?:\w+ )?(?:experience|skills)|habe ich|ich habe|meine (?:\w+ )?(?:Erfahrung\w*|Kenntnisse)|entwickelte ich|ich entwickelte)\b/i.test(paragraph.text)) report(where, sentences(paragraph.text)[0]?.text.trim() ?? paragraph.text, 'Karva could not link this paragraph to a confirmed fact in your profile. Check that it is true.');
  });
  if (!userEdited && letter.paragraphs.length && !letter.paragraphs.some(paragraph => paragraph.postingQuote.trim().split(/\s+/).length >= 3)) report('letter:0', '', 'The letter does not refer to anything specific in the posting.');

  const strangers = letter.greeting.split(/[^\p{L}\p{N}]+/u).filter(word => /^\p{Lu}/u.test(word) && !greetingWords.has(word.toLowerCase()) && !has(posting, word));
  if (strangers.length) report('letter:greeting', strangers.join(' '), 'This name is not in the posting. Check who the letter is for.');
  const body = [letter.subject, letter.greeting, ...letter.paragraphs.map(item => item.text)].join(' \n ');
  // "Muster" is enough for "Muster Data Solutions GmbH", but a first word like "The" or "Deutsche" proves nothing.
  const first = company.split(/\s+/).find(word => word.length > 3 && !/^(?:the|die|der|das|deutsche[rs]?|german|first|new|data|digital)$/i.test(word));
  if (company && !plain(body).includes(plain(company)) && !(first && has(body, first))) report('letter:subject', letter.subject, `The letter never names the company ${job.company.trim()}.`);

  const lengths = letter.paragraphs.map(item => item.text.split(/\s+/).filter(Boolean).length), total = lengths.reduce((sum, value) => sum + value, 0);
  if (total > maxLetterWords) { const longest = lengths.indexOf(Math.max(...lengths)); report(`letter:${longest}`, sentences(letter.paragraphs[longest].text)[0].text.trim(), `The letter has ${total} words and may not fit on one page. Shorten it to about 330 words, starting with this long paragraph.`); }
  return issues;
}
