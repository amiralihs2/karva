import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cvCheck, keywordsOf, layoutChecks, provenBy, provenKeywords, verifyKeywords, type ProofFact } from '../src/jobs/cvcheck.ts';
import { cvParagraphs, cvStructure, letterDocx, type CvStructure } from '../src/jobs/docx.ts';
import { zip } from './zip.ts';

// Every person, company and text here is invented.
const structure: CvStructure = { lines: [], margins: '', textBoxes: '', pictures: 0, columns: 1, tableShare: 0 };
const job = (description: string, keywords?: string[]) => ({ title: 'Werkstudent Reporting (m/w/d)', company: 'Muster Daten GmbH', description, ...(keywords ? { match: { keywords: keywords.map(word => ({ word, importance: 'must' as const })) } } : {}) });
const cv = (...lines: string[]) => lines.map((text, index) => ({ index, text }));
const check = (word: string, text: string) => cvCheck({ job: job(word, [word]), paragraphs: cv(text), structure, facts: [] }).keywords[0].before;
const fact = (id: string, category: ProofFact['category'], label: string, value: string): ProofFact => ({ id, category, label, value });

test('a keyword is found in every usual spelling and never inside another word', () => {
  for (const [word, text] of [['Power BI', 'PowerBI reports'], ['PowerBI', 'Power-BI'], ['Postgres', 'PostgreSQL 14'], ['ML', 'Machine-Learning models'], ['JavaScript', 'JS, CSS'], ['R', 'Python, R, SQL'], ['R', 'R-Programmierung'], ['R', 'Statistik mit R.'], ['C', 'C/C++'], ['C++', 'C++17'], ['C#', 'C#/.NET'],
    ['.NET', 'ASP.NET Core'], ['Excel', 'Excelkenntnisse'], ['Excel', 'MS-Excel'], ['Python', 'Python3'], ['Datenanalyse', 'Datenanalysen'], ['Dashboards', 'a dashboard'], ['REST APIs', 'REST-API'], ['HTML/CSS', 'CSS, HTML5'], ['A/B-Testing', 'A/B tests'], ['Go', 'Python, Go'], ['Vue.js', 'Vue'], ['Kubernetes', 'k8s'], ['Qualitätsmanagement', 'Qualitaetsmanagement'], ['M.Sc.', 'MSc Informatik']]) assert.equal(check(word, text), true, `${word} in ${text}`);
  for (const [word, text] of [['ML', '5 ml'], ['JS', 'Node.js'], ['Java', 'JavaScript'], ['SQL', 'PostgreSQL'], ['R', 'R&D team'], ['R', 'Lena R. Winter'], ['C', 'C++'], ['C', 'Führerschein Klasse C'], ['C++', 'C, C#'], ['.NET', 'www.beispiel.net'], ['.NET', 'net salary'], ['Excel', 'I excel at this'], ['IT', 'It is'], ['Git', 'GitHub'], ['Go', 'Go-to-market'], ['Business Intelligence', 'bi-weekly'], ['Business Intelligence', 'Power BI'], ['Power BI', 'power, bi'], ['Deutsch', 'German (B1)']]) assert.equal(check(word, text), false, `${word} in ${text}`);
});
test('only skills that really stand in the posting become keywords', () => {
  const text = job('Python, Power-BI und Datenanalysen. Teamfähigkeit ist wichtig. Kontakt: lena@example.org, Muster Daten, Tel. 030 1234567.');
  const found = verifyKeywords(['Python', 'python ', 'Kafka', 'Teamfähigkeit', 'Muster Daten', 'lena@example.org', '030 1234567', '„PowerBI“', 'Power BI', 'Datenanalyse', 'E-Mail', '...', ''].map(word => ({ word, importance: 'must' as const })), text);
  assert.deepEqual(found.map(({ word }) => word), ['Python', 'PowerBI', 'Datenanalyse']);
  assert.equal(verifyKeywords(Array.from({ length: 40 }, (_, index) => ({ word: `Tool${index}x`, importance: 'must' as const })), job(Array.from({ length: 40 }, (_, index) => `Tool${index}x`).join(', '))).length, 16);
});
test('without a check by ChatGPT known skill words are found in the posting', () => {
  const { from, keywords } = keywordsOf(job('Du analysierst Daten mit Python, R und SQL.\nErfahrung mit PowerBI oder Tableau ist von Vorteil. Excelkenntnisse sind nötig.\nSehr gute Deutsch- und Englischkenntnisse (C1). You excel at teamwork. Our R&D team has Go-to-market plans.'));
  assert.equal(from, 'words');
  assert.deepEqual(keywords.map(({ word, importance }) => `${word} ${importance}`), ['Python must', 'R must', 'SQL must', 'PowerBI nice', 'Tableau nice', 'Excel must', 'Deutsch must', 'Englisch must']);
  assert.deepEqual(keywordsOf(job('A German company in Berlin. We go far and swift. Max R. Muster will answer you.')).keywords, []);
  assert.equal(keywordsOf(job('Python and SQL', [])).from, 'words');
});
test('proof comes only from facts that say yes', () => {
  const facts = [fact('german', 'language', 'German', 'B1'), fact('no', 'answer', 'Have you used Tableau?', 'No, not yet'), fact('yes', 'answer', 'Do you know Kafka?', 'Yes, in one project'), fact('open', 'answer', 'Which tools do you know, for example Jira?', 'Confluence'),
    fact('degree', 'education', 'Degree', 'B.Sc. Computer Science'), fact('web', 'skill', 'Web', 'HTML, CSS'), fact('db', 'skill', 'Databases', 'Postgres')];
  const proof = Object.fromEntries(provenBy(['Deutsch', 'Deutsch C1', 'Tableau', 'Kafka', 'Jira', 'Informatik', 'HTML/CSS', 'HTML/PHP', 'SQL', 'PostgreSQL'], facts));
  assert.deepEqual(proof, { Deutsch: ['german'], 'Deutsch C1': [], Tableau: [], Kafka: ['yes'], Jira: [], Informatik: ['degree'], 'HTML/CSS': ['web'], 'HTML/PHP': [], SQL: ['db'], PostgreSQL: ['db'] });
});
test('the check compares the CV before and after the changes', () => {
  const posting = job('Power BI, SQL, Tableau', ['Power BI', 'SQL', 'Tableau']), paragraphs = cv('Lena Winter', 'Built BI reports', 'SQL queries'), facts = [fact('bi', 'experience', 'Intern', 'Reports in PowerBI and SQL')];
  const edits = [{ paragraph: 1, action: 'rewrite' as const, text: 'Built Power BI reports' }, { paragraph: 2, action: 'remove' as const, text: '' }];
  assert.deepEqual(cvCheck({ job: posting, paragraphs, structure, edits, facts, pdf: { cvPages: 2, letterPages: 1 } }).keywords.map(({ word, before, after, factIds }) => [word, before, after, factIds]), [['Power BI', false, true, ['bi']], ['SQL', true, false, ['bi']], ['Tableau', false, false, []]]);
  assert.equal('after' in cvCheck({ job: posting, paragraphs, structure, facts }).keywords[0], false);
  // The writer learns only what is proven, and what the CV does not say yet.
  assert.deepEqual(provenKeywords(posting, facts, paragraphs), [{ word: 'Power BI', factIds: ['bi'], inCv: false }, { word: 'SQL', factIds: ['bi'], inCv: true }]);
});

type Row = [word: string, cv: string, facts: [ProofFact['category'], string, string][], expected: '' | 'cv' | 'other' | 'proven' | 'cv proven' | 'other proven'];
const table = (rows: Row[]) => { for (const [word, text, facts, expected] of rows) {
  const { keywords: [found] } = cvCheck({ job: job(word, [word]), paragraphs: cv(text), structure, facts: facts.map(([category, label, value], index) => fact(String(index), category, label, value)) });
  assert.equal([found.before ? 'cv' : '', found.translated ? 'other' : '', found.factIds.length ? 'proven' : ''].filter(Boolean).join(' '), expected, `${word} | ${text} | ${JSON.stringify(facts)}`);
} };
const german: Row[2] = [['language', 'German', 'C1']], tools: Row[2] = [['skill', 'Skills', 'Kafka, Python, SQL, Spark']];
test('German and English keywords, CVs and facts fit together', () => table([
  ['Deutschkenntnisse', 'Sprachen: Deutsch C1, Englisch C1', german, 'cv proven'], ['Deutschkenntnisse', 'Languages: German C1', german, 'other proven'], ['Deutschkenntnisse', 'Languages: English', [], ''],
  ['Deutsch', 'German (B1)', german, 'other proven'], ['German', 'Deutsch B1', german, 'other proven'], ['Deutsch in Wort und Schrift', 'Deutsch C1', german, 'cv proven'], ['Kenntnisse in Deutsch', 'Deutsch', german, 'cv proven'],
  ['Deutsch- und Englischkenntnisse', 'Deutsch, Englisch', [...german, ['language', 'English', 'C1']], 'cv proven'], ['Deutsch- und Englischkenntnisse', 'Deutsch', german, ''], ['Deutsch und Englisch', 'Deutsch, English', german, 'other'],
  ['Sehr gute Deutschkenntnisse', 'Deutsch B1', [['language', 'German', 'B1']], ''], ['Deutsch C1', 'Deutsch (C1)', german, 'cv proven'], ['Deutsch C1', 'German C1', german, 'other proven'], ['Deutsch C1', 'Deutsch B1', [['language', 'German', 'B1']], ''], ['Deutsch (B2)', 'Deutsch C1', german, 'cv proven'], ['Deutsch C1', 'Deutsch', [['language', 'German', 'C1 course until May']], ''],
  ['Polnischkenntnisse', 'Polnisch', [['language', 'Polnisch', 'B2']], 'cv proven'], ['Python-Kenntnisse', 'Kafka, Python', tools, 'cv proven'], ['Python Kenntnisse', 'Python3', tools, 'cv proven'], ['Python-Erfahrung', 'Java', tools, 'proven'], ['SQL skills', 'SQL', tools, 'cv proven'], ['experience with Python', 'Python', tools, 'cv proven'], ['Grundkenntnisse in Python', 'Python', tools, 'cv proven'], ['Mehrjährige Python-Erfahrung', 'Python', tools, ''],
  ['R-Kenntnisse', 'Python, R', [['skill', 'Tools', 'R']], 'cv proven'], ['Excelkenntnisse', 'MS Excel', [], 'cv'], ['Blender-Kenntnisse', 'Blender', [['skill', 'Tools', 'Blender']], 'cv proven'],
  ['Apache Kafka', 'Kafka, Python', tools, 'cv proven'], ['Kafka', 'Apache Kafka', tools, 'cv proven'], ['Apache Spark', 'Spark', tools, 'cv proven'], ['Apache Spark', 'a spark of joy', [], ''], ['Apache Airflow', 'Airflow', [], 'cv'], ['Airflow', 'airflow simulation of a wing', [], ''], ['Google BigQuery', 'BigQuery', [], 'cv'],
  // The part before the ending says nothing alone.
  ['Projekterfahrung', 'Projekt Wetterdaten', [['experience', 'Projekt', 'Projekt Wetterdaten']], ''], ['Projekt-Erfahrung', 'Projekt Wetterdaten', [], ''], ['IT-Kenntnisse', 'IT support', [['experience', 'Job', 'IT support']], ''], ['Programmierkenntnisse', 'Python', tools, ''], ['Technische Kenntnisse', 'Technische Universität', [['education', 'Degree', 'Technische Universität']], ''], ['Office-Kenntnisse', 'Office manager', [], ''], ['User Experience', 'user support', [], ''], ['work experience', 'work', [], ''],
  ['Datenanalyse', 'Python, SQL, data analysis', [['skill', 'Skills', 'data analysis']], 'other proven'], ['Data Analytics', 'data analysis', [['skill', 'Skills', 'data analysis']], 'proven'], ['Informatik', 'B.Sc. Computer Science', [['education', 'Degree', 'B.Sc. Computer Science']], 'other proven'], ['Data Visualization', 'data visualisation', [], 'cv'], ['Maschinelles Lernen', 'ML models', [], 'other'], ['SQL', 'PostgreSQL', [['skill', 'Databases', 'PostgreSQL']], 'proven'],
  // The CV of a person says what it says; a wish in the profile is no skill.
  ['Docker', 'Python', [['skill', 'Skills', 'Python; would like to learn Docker']], ''], ['Kafka', 'Python', [['experience', 'Interests', 'Kafka']], ''], ['Docker', '', [['skill', 'Docker', 'None']], ''], ['Docker', '', [['skill', 'Docker', 'Interested in it']], ''], ['SAP', 'Python', [['experience', 'Intern', 'Production planning with SAP without delays']], 'proven'],
]));
test('single letters are the languages only where they stand for them', () => {
  for (const [word, text] of [['R', 'Migration from SAP R/3 to S/4HANA'], ['C', 'cooled to 20 °C'], ['C', '20 C'], ['C', 'Objective-C'], ['C', 'USB-C'], ['C', 'C-Level reports'], ['R', 'R-Wert'], ['R', 'Supervisor: Anna R.'], ['R', 'Anna R.\nPython'], ['R', 'Betreut von R. Muster'], ['R', 'F&R'], ['R', 'R & D'], ['C', 'Gruppe C']]) table([[word, text, [['experience', 'Intern', text]], '']]);
  for (const [word, text] of [['R', 'Python & R'], ['R', 'R & Python'], ['C', 'C & C++'], ['C', 'C & Python'], ['R', 'Python und R.'], ['R', 'Programming in R.'], ['R', 'R/Python'], ['R', 'R-Skripte'], ['C', 'Embedded C'], ['C', 'Programmed in Embedded C.'], ['R', 'Advanced R.'], ['R', 'Datenanalyse R.']]) table([[word, text, [['experience', 'Intern', text]], 'cv proven']]);
  assert.deepEqual(verifyKeywords([{ word: 'R', importance: 'must' }], job('R & Python')).map(({ word }) => word), ['R']);
  assert.deepEqual(keywordsOf(job('Wissen in R & Python')).keywords.map(({ word }) => word), ['R', 'Python']);
  assert.deepEqual(keywordsOf(job('Alte Systeme (R/3) und R & D')).keywords, []);
});
test('an answer proves only what it says yes to', () => {
  const proves = (word: string, question: string, answer: string) => provenBy([word], [fact('a', 'answer', question, answer)]).get(word)!.length > 0;
  for (const [word, question, answer] of [
    ['Tableau', 'Do you have experience with Power BI or Tableau?', 'Yes, with Power BI'], ['Tableau', 'Do you have experience with Power BI or Tableau?', 'Yes, Power BI only'], ['Tableau', 'Do you have experience with Power BI or Tableau?', 'Yes'], ['Tableau', 'Haben Sie Erfahrung mit Power BI/Tableau?', 'Ja'], ['Tableau', 'Do you know tools such as Tableau?', 'Yes'],
    ['Docker', 'Would you like to learn Docker?', 'Yes'], ['Docker', 'Möchtest du Docker lernen?', 'Ja'], ['Docker', 'Are you interested in using Docker?', 'Yes'], ['Docker', 'Do you need training to use Docker?', 'Yes'], ['Docker', 'Are you learning Docker?', 'Yes'], ['Docker', 'Do you know what Docker is?', 'Yes'], ['Docker', 'Is Docker new to you?', 'Yes'], ['Docker', 'What would you like to learn?', 'Docker'], ['Docker', 'Which tools do you not know?', 'Docker'],
    ['Kafka', 'Haben Sie noch keine Erfahrung mit Kafka?', 'Ja'], ['Kafka', 'Have you never used Kafka?', 'Yes'], ['Kafka', 'Do you know Kafka?', 'Yes, a little'], ['Kafka', 'Do you know Kafka?', 'Yes, I have heard of it'], ['Kafka', 'The job asks for Kafka. Have you used Spark?', 'Yes'], ['Kafka', 'Do you know Kafka?', 'Kafka is new to me'], ['Git', 'Do you have a GitHub account?', 'Yes.'],
    ['Tableau', 'Do you know Tableau?', 'I am interested in Tableau'], ['Tableau', 'Do you know Tableau?', 'I used Power BI instead of Tableau'], ['Tableau', 'Kennst du Tableau?', 'Nein'], ['Tableau', 'Kennst du Tableau?', 'Ja, davon gehört'], ['Deutsch C1', 'Do you speak German at C1 level?', 'Yes, B1'],
    ['Kafka', 'Did you list Kafka by mistake as a skill?', 'Yes'], ['Kafka', 'Can you remove Kafka from your skills?', 'Yes'], ['Kafka', 'Have you ever failed using Kafka?', 'Yes'], ['Kafka', 'Do you have friends with Kafka experience?', 'Yes'], ['Power BI', 'Do you know Power BI, Tableau or Qlik?', 'Yes'], ['Deutsch', 'Where did you work?', 'Deutsche Bahn'], ['Deutsch', 'Do you speak to German customers?', 'Yes'],
  ]) assert.equal(proves(word, question, answer), false, `${word}: ${question} ${answer}`);
  for (const [word, question, answer] of [
    ['Docker', 'Have you used Docker?', 'Yes'], ['Docker', 'Have you used Docker?', 'Yes, I have.'], ['Docker', 'Hast du Erfahrung mit Docker?', 'Ja, natürlich!'], ['Docker', 'Haben Sie mit Docker gearbeitet?', 'Ja, seit 2 Jahren'], ['SQL', 'Do you know Python and SQL?', 'Yes'], ['Machine Learning', 'Have you used machine learning?', 'Yes, in my thesis'],
    ['Power BI', 'Do you have experience with Power BI or Tableau?', 'Yes, with Power BI'], ['Deutsch', 'Do you speak German?', 'Yes, B1'], ['Confluence', 'Which tools do you know, for example Jira?', 'Confluence'],
    ['Python', 'What was your thesis about?', 'I used Python to predict future prices'], ['Docker', 'What did you build?', 'A web shop with Docker for a customer who needed it'], ['Docker', 'How do you deploy?', 'Docker, with little downtime'], ['SQL', 'Kannst du SQL?', 'Ja'], ['SQL', 'Is SQL one of your skills?', 'Yes'],
    ['Deutsch C1', 'Do you speak German at C1 level?', 'Yes'], ['Deutsch C1', 'How good is your German?', 'C1'], ['Deutsch B1', 'Welches Deutschniveau hast du?', 'B1'], ['CI/CD', 'Have you worked with CI/CD?', 'Yes'],
  ]) assert.equal(proves(word, question, answer), true, `${word}: ${question} ${answer}`);
});
test('a language is only the language itself, with its level on the same line', () => {
  const both = (word: string, category: ProofFact['category'], label: string, value: string, expected: Row[3]) => table([[word, value, [[category, label, value]], expected]]);
  both('Deutschkenntnisse', 'experience', 'Praktikum', 'Deutsche Bahn', ''); both('Englischkenntnisse', 'education', 'Verein', 'English literature club', ''); both('Deutsch', 'experience', 'Praktikum', 'Deutsche Bank', ''); both('German', 'experience', 'Intern', 'German Aerospace Center', '');
  both('Deutsch', 'experience', 'Praktikum', 'Berichte auf Deutsch, Englisch', 'cv'); both('Englisch', 'experience', 'Vortrag', 'Vortrag auf Englisch vor 80 Personen', 'cv'); both('Spanisch', 'language', 'Sprachen', 'Deutsch Muttersprache, Spanisch Grundkenntnisse', 'cv proven'); both('German', 'language', 'Languages', 'German market', '');
  for (const line of ['Deutsch: C1', 'Deutsch – C1', 'Deutsch | C1', 'Deutsch, C1', 'Deutsch (Niveau C1)', 'Deutsch: fließend (C1)', 'C1 Deutsch', 'Englisch B2, Deutsch C1', 'Muttersprache: Deutsch']) for (const word of ['Deutsch C1', 'Deutsch B2', 'Deutschkenntnisse (mind. C1)']) table([[word, line, german, 'cv proven']]);
  for (const line of ['Deutsch: B1', 'Deutsch, Englisch C1', 'Deutsch (B1/C1)', 'Deutsch: B2, C1 geplant', 'Deutsch B1, C1 Englisch', 'Deutsch']) table([['Deutsch C1', line, [['language', 'Sprachen', line]], '']]);
  for (const value of ['Niveau C1', 'Fluent (C1)', 'fließend, C1', 'C2']) table([['Deutsch C1', '', [['language', 'German', value]], 'proven']]);
  table([['Deutsch B2', '', [['language', 'German', 'B2 certificate, preparing C1']], 'proven'], ['Deutsch C1', '', [['language', 'German', 'B2 certificate, preparing C1']], ''], ['Deutsch', '', [['language', 'German', 'None']], ''], ['Deutsch', '', [['language', 'German', 'planned']], ''], ['Deutsch B1', '', [['language', 'German', 'B1, still learning']], 'proven'], ['Deutsch C1', '', [['language', 'German', 'C1 (planned)']], '']]);
});
test('a denied or planned part of a list proves nothing, the rest does', () => {
  const proves = (word: string, category: ProofFact['category'], label: string, value: string) => provenBy([word], [fact('a', category, label, value)]).get(word)!.length > 0;
  for (const label of ['Goal tracking app', 'Interest rate model', 'Planned maintenance dashboard', 'Interests recommender']) assert.equal(proves('Python', 'experience', label, 'Built with Python'), true, label);
  for (const label of ['Goals', 'Interests:', 'Meine Ziele', 'Hobbys und Interessen', 'Planned']) assert.equal(proves('Python', 'experience', label, 'Python'), false, label);
  for (const [word, value] of [['Kafka', 'No. 1 team: built Kafka pipelines'], ['Power Apps', 'No-code tools: Power Apps'], ['Docker', 'Docker, no Kubernetes'], ['Docker', 'Docker (noch kein Kubernetes)'], ['Python', 'Python, Docker (planned)'], ['Machine Learning', 'Python, Machine Learning']]) for (const category of ['skill', 'experience'] as const) assert.equal(proves(word, category, 'Tools', value), true, value);
  for (const [word, value] of [['Kubernetes', 'Docker, no Kubernetes'], ['Kubernetes', 'Docker (noch kein Kubernetes)'], ['Docker', 'Python, Docker (planned)'], ['Docker', 'Python; planned: Kafka, Docker'], ['Docker', 'Docker: none']]) assert.equal(proves(word, 'skill', 'Tools', value), false, value);
  // The CV itself is only compared word by word, as a hiring program does it.
  table([['Kubernetes', 'Docker (noch kein Kubernetes)', [['skill', 'Tools', 'Docker (noch kein Kubernetes)']], 'cv']]);
});
test('people and places are no keywords, and one skill is listed once', () => {
  const words = (list: string[], description: string, location = '') => verifyKeywords(list.map(word => ({ word, importance: 'must' as const })), { ...job(description), location }).map(({ word }) => word);
  const posting = 'Python und Blender. Du bist Ansprechpartner für Produktdesign.\nAnsprechpartnerin Frau Meier, Lena Meier (HR), Berlin, Musterstadt\nKontakt: Max Winter\nDr. Sommer';
  assert.deepEqual(words(['Frau Meier', 'Lena Meier', 'Lena Meier (HR)', 'Meier', 'Berlin', 'Musterstadt', 'Max Winter', 'Dr. Sommer', 'Sommer', 'Python', 'Blender', 'Produktdesign'], posting, 'Musterstadt (Nord), Deutschland'), ['Python', 'Blender', 'Produktdesign']);
  assert.deepEqual(words(['Deutsch', 'Deutschkenntnisse', 'Apache Kafka', 'Kafka', 'Python-Kenntnisse', 'Python'], 'Deutschkenntnisse, Deutsch, Apache Kafka, Python-Kenntnisse'), ['Deutsch', 'Apache Kafka', 'Python-Kenntnisse']);
  assert.deepEqual(words(['Python-Kenntnisse', 'Contact Center', 'MS Office'], 'Python. Contact Center Software. MS Office'), ['Python', 'Contact Center', 'MS Office']);
  assert.deepEqual(words(['Blender', 'Unity'], 'Experience with Contact Management Systems, Blender and Unity'), ['Blender', 'Unity']);
  assert.deepEqual(words(['Max Winter', 'Blender', 'Figma', 'Deutschkenntnisse'], 'Fragen? Kontakt: Max Winter. Du bringst mit: Blender, Figma, Deutschkenntnisse'), ['Blender', 'Figma', 'Deutschkenntnisse']);
  assert.deepEqual(words(['Epidemiologie', 'Radiologie'], 'Medical Contact Lens Research, Epidemiologie, Radiologie'), ['Epidemiologie', 'Radiologie']);
  assert.deepEqual(words(['Max Winter', 'Lena Sommer', 'Blender'], 'Ansprechpartner/in (m/w/d): Max Winter, Blender\nContact: Dr. Lena Sommer'), ['Blender']);
  assert.deepEqual(words(['Max Winter', 'Deutsch B2'], 'Fragen an Herrn Dr. Max Winter. Deutsch: B2'), ['Deutsch B2']);
});
test('a translation counts for the CV as it is with the changes', () => {
  const run = (text: string) => { const { word: _, importance: __, factIds: ___, ...rest } = cvCheck({ job: job('Datenanalyse', ['Datenanalyse']), paragraphs: cv('Python, data analysis'), structure, facts: [], edits: [{ paragraph: 0, action: 'rewrite', text }] }).keywords[0]; return rest; };
  assert.deepEqual([run('data analysis'), run('Datenanalyse'), run('Python')], [{ before: false, after: false, translated: true }, { before: false, after: true }, { before: false, after: false }]);
});

const main = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main', p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const root = (name: string, body: string) => `<w:${name} xmlns:w="${main}" xmlns:mc="mc" xmlns:pic="pic" xmlns:v="v">${body}</w:${name}>`;
const file = (body: string, header = '', section = '') => zip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': root('document', `<w:body>${body}<w:sectPr>${section}</w:sectPr></w:body>`), 'word/header1.xml': root('hdr', header || p('')) });
const long = Array.from({ length: 30 }, () => p('Built weekly reports for the team and checked the numbers')).join(''), usual = [p('Lena Winter'), p('lena@example.org'), p('Berufserfahrung'), long, p('Ausbildung'), p('B.Sc.'), p('Kenntnisse')].join('');
const problems = async (buffer: Buffer) => layoutChecks(await cvStructure(buffer)).filter(item => !item.ok).map(item => item.id);

test('the file itself is checked for what programs cannot read', async () => {
  assert.deepEqual(await problems(file(usual)), []);
  assert.deepEqual(await problems(file(usual.replace(p('lena@example.org'), ''), p('lena@example.org'))), ['contact']);
  assert.deepEqual(await problems(file(usual.replace(p('lena@example.org'), ''))), ['email']);
  assert.deepEqual(await problems(file(usual.replace('Ausbildung', 'Meine Zeit'))), ['headings']);
  assert.deepEqual(await problems(file(usual, '', '<w:cols w:num="2"/>')), ['columns']);
  const box = `<w:txbxContent>${p('Skills in a box')}</w:txbxContent>`;
  const boxed = file(`${usual}<w:p><w:r><mc:AlternateContent><mc:Choice>${box}</mc:Choice><mc:Fallback>${box}</mc:Fallback></mc:AlternateContent></w:r><w:r><w:t>outside</w:t></w:r></w:p>`);
  assert.deepEqual([await problems(boxed), (await cvStructure(boxed)).textBoxes], [['textbox'], 'Skills in a box\n']);
  assert.deepEqual(await problems(file(`${usual}<w:p><w:r><pic:pic/></w:r></w:p>`)), []);
  assert.deepEqual(await problems(file(`${usual}<w:p><w:r><pic:pic/><pic:pic/></w:r></w:p>`)), ['pictures']);
  assert.deepEqual(await problems(file(`${usual}<w:tbl><w:tr><w:tc>${p('Tools')}</w:tc><w:tc>${p('Python')}</w:tc></w:tr></w:tbl>`)), []);
  assert.deepEqual(await problems(file(`<w:tbl><w:tr><w:tc>${p('2024')}</w:tc><w:tc>${usual}</w:tc></w:tr></w:tbl>`)), ['tables']);
  assert.deepEqual(await problems(file(usual.replace(long, ''))), ['length']);
  for (const item of layoutChecks(await cvStructure(file(usual)))) assert.ok(item.title && item.detail.length < 220);
});
test('hostile files and texts are read in linear time', async () => {
  const start = performance.now();
  for (const text of ['a'.repeat(200_000), 'R '.repeat(100_000), 'a.'.repeat(100_000), 'M. '.repeat(60_000), 'good, '.repeat(40_000), 'Kontakt Frau '.repeat(15_000), 'Contact: A'.repeat(20_000), 'C & '.repeat(50_000), 'do you use '.repeat(20_000), 'German and '.repeat(20_000), 'Deutsch C1, '.repeat(17_000), 'no (planned) '.repeat(15_000), ' '.repeat(200_000), '-'.repeat(200_000)]) {
    const posting = { ...job(text), match: { keywords: Array.from({ length: 16 }, () => ({ word: text.slice(0, 60), importance: 'must' as const })) } };
    cvCheck({ job: posting, paragraphs: cv(text), structure: { ...structure, lines: [text], margins: text }, facts: [fact('x', 'skill', text.slice(0, 400), text.slice(0, 600)), fact('y', 'answer', `${text.slice(0, 399)}?`, 'Yes')] });
    verifyKeywords(posting.match.keywords, posting); keywordsOf(job(text));
  }
  await cvStructure(file(`${'<w:sdt>'.repeat(20_000)}${p('deep')}${'</w:sdt>'.repeat(20_000)}`));
  await cvStructure(file(`<w:p><w:r>${'<w:t>x</w:t>'.repeat(100_000)}</w:r></w:p>`, `<w:p ${'"'.repeat(20_000)}`));
  assert.ok(performance.now() - start < 6000, `${Math.round(performance.now() - start)} ms`);
});
test('a letter made by Karva is a file the check can read', async () => {
  const buffer = letterDocx({ letter: { subject: 'Application', greeting: 'Hello', closing: 'Kind regards', paragraphs: [{ text: 'I know SQL.', factIds: [], postingQuote: '' }] }, language: 'English', name: 'Lena Winter', contact: ['lena@example.org'], company: 'Muster', date: new Date('2026-03-20T10:00:00Z') });
  assert.deepEqual((await cvStructure(buffer)).lines, (await cvParagraphs(buffer)).map(({ text }) => text));
});
