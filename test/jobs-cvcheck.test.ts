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
  for (const text of ['a'.repeat(200_000), 'R '.repeat(100_000), 'a.'.repeat(100_000), 'M. '.repeat(60_000), 'good, '.repeat(40_000), ' '.repeat(200_000), '-'.repeat(200_000)]) {
    const posting = { ...job(text), match: { keywords: Array.from({ length: 16 }, () => ({ word: text.slice(0, 60), importance: 'must' as const })) } };
    cvCheck({ job: posting, paragraphs: cv(text), structure: { ...structure, lines: [text], margins: text }, facts: [fact('x', 'skill', text.slice(0, 400), text.slice(0, 600))] });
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
