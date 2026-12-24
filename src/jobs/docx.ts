import { buffer as streamBuffer, text as streamText } from 'node:stream/consumers';
import { crc32, deflateRawSync } from 'node:zlib';
import yauzl from 'yauzl';
import { AppError } from '../domain.ts';
import { inspectDocx } from '../documents.ts';
import type { Draft, Language } from './types.ts';

type ZipEntry = { name: Buffer; method: 0 | 8; crc: number; size: number; data: Buffer; date: number; time: number; attributes: number };
type XmlNode = { name: string; start: number; openEnd: number; closeStart: number; end: number; parent?: XmlNode; children: XmlNode[] };
type Style = { basedOn?: string; heading: boolean; bullet: boolean; bold: boolean };
export type CvParagraph = { index: number; text: string; editable: boolean };
export type DocxEdit = { paragraph: number; action: 'rewrite' | 'remove'; text: string };

const unreadable = () => new AppError(400, 'Karva cannot edit this DOCX. Open it in Word, save it again and import it once more.');

// ---- ZIP ----

/** Entries stay compressed exactly as they are, so untouched parts are copied and never re-encoded. */
async function readZip(buffer: Buffer): Promise<ZipEntry[]> {
  const zip = await yauzl.fromBufferPromise(buffer);
  const entries: ZipEntry[] = [];
  for await (const entry of zip.eachEntry()) {
    if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) throw unreadable();
    entries.push({
      name: Buffer.from(entry.fileName, 'utf8'), method: entry.compressionMethod, crc: entry.crc32, size: entry.uncompressedSize,
      data: await streamBuffer(await zip.openReadStreamPromise(entry, { decodeFileData: false })),
      date: entry.lastModFileDate, time: entry.lastModFileTime, attributes: entry.externalFileAttributes,
    });
  }
  return entries;
}

function packed(name: string, content: string, date: number, time: number): ZipEntry {
  const raw = Buffer.from(content, 'utf8');
  return { name: Buffer.from(name, 'utf8'), method: 8, crc: crc32(raw), size: raw.length, data: deflateRawSync(raw), date, time, attributes: 0 };
}

function writeZip(entries: ZipEntry[]): Buffer {
  const files: Buffer[] = [], directory: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    // Fields shared by the local header and the central directory: version, flags (UTF-8 names), method, time, date, crc, sizes, name length, extra length.
    const shared = Buffer.alloc(26);
    shared.writeUInt16LE(20, 0); shared.writeUInt16LE(entry.name.some(byte => byte > 127) ? 0x0800 : 0, 2); shared.writeUInt16LE(entry.method, 4);
    shared.writeUInt16LE(entry.time, 6); shared.writeUInt16LE(entry.date, 8); shared.writeUInt32LE(entry.crc, 10);
    shared.writeUInt32LE(entry.data.length, 14); shared.writeUInt32LE(entry.size, 18); shared.writeUInt16LE(entry.name.length, 22);
    const central = Buffer.alloc(6);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(entry.attributes, 6); tail.writeUInt32LE(offset, 10);
    files.push(Buffer.from([0x50, 0x4b, 3, 4]), shared, entry.name, entry.data);
    directory.push(central, shared, tail, entry.name);
    offset += 30 + entry.name.length + entry.data.length;
  }
  const size = directory.reduce((sum, part) => sum + part.length, 0), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(size, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, ...directory, end]);
}

async function readPart(buffer: Buffer, name: string) {
  const zip = await yauzl.fromBufferPromise(buffer);
  for await (const entry of zip.eachEntry()) if (entry.fileName === name) return streamText(await zip.openReadStreamPromise(entry));
}

// ---- XML ----

const token = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(\/?)([^\s\/>!?]+)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>|<!/g;
const mainNamespace = /xmlns(?::([\w.-]+))?\s*=\s*["'](?:http:\/\/schemas\.openxmlformats\.org\/wordprocessingml\/2006\/main|http:\/\/purl\.oclc\.org\/ooxml\/wordprocessingml\/main)["']/;

/** Element positions in the source text. Edits cut and insert there, so everything else keeps its exact bytes. */
function parse(xml: string) {
  const nodes: XmlNode[] = [];
  let prefix: string | undefined, current: XmlNode | undefined;
  for (const match of xml.matchAll(token)) {
    const [whole, closing, rawName, attributes, selfClosing] = match, start = match.index, end = start + whole.length;
    if (!rawName) { if (whole === '<!') throw unreadable(); continue; }
    if (prefix === undefined) {
      const found = (attributes ?? '').match(mainNamespace);
      if (!found) throw unreadable();
      prefix = found[1] ? `${found[1]}:` : '';
    }
    const name = prefix ? rawName.startsWith(prefix) ? `w:${rawName.slice(prefix.length)}` : rawName : rawName.includes(':') ? rawName : `w:${rawName}`;
    if (closing) {
      if (!current || current.name !== name) throw unreadable();
      current.closeStart = start; current.end = end; current = current.parent;
      continue;
    }
    const node: XmlNode = { name, start, openEnd: end, closeStart: end, end, parent: current, children: [] };
    current?.children.push(node); nodes.push(node);
    if (!selfClosing) current = node;
  }
  if (current || prefix === undefined) throw unreadable();
  return { xml, nodes, prefix };
}
type Xml = ReturnType<typeof parse>;

const child = (node: XmlNode | undefined, name: string) => node?.children.find(item => item.name === name);
const inside = (node: XmlNode): XmlNode[] => node.children.flatMap(item => [item, ...inside(item)]);
const ancestors = (node: XmlNode): XmlNode[] => node.parent ? [node.parent, ...ancestors(node.parent)] : [];
const source = ({ xml }: Xml, node?: XmlNode) => node ? xml.slice(node.start, node.end) : '';
const attribute = ({ xml }: Xml, node: XmlNode | undefined, name: string) =>
  node && xml.slice(node.start, node.openEnd).match(new RegExp(`\\s(?:[\\w.-]+:)?${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`))?.slice(1).find(value => value !== undefined);
const enabled = (doc: Xml, node?: XmlNode) => !!node && !/^(?:0|false|off|none)$/.test(attribute(doc, node, 'val') ?? '');

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (value: string) => value.split(/(<!\[CDATA\[[\s\S]*?\]\]>)/).map(part => part.startsWith('<![CDATA[') ? part.slice(9, -3)
  : part.replace(/<!--[\s\S]*?-->/g, '').replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (whole, hex, decimal, name) => {
    const code = hex ? parseInt(hex, 16) : decimal ? Number(decimal) : undefined;
    return code === undefined ? entities[name] ?? whole : code <= 0x10ffff ? String.fromCodePoint(code) : '';
  })).join('');
/** XML 1.0 cannot hold control characters or lone surrogates; invisible direction marks could hide text from the reader. */
const clean = (value: string) => value.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u200b\u202a-\u202e\u2060-\u2069\ufeff\ufffe\uffff]|\p{Surrogate}/gu, '');
const escape = (value: string) => clean(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// ---- Paragraphs ----

const runText: Record<string, string> = { 'w:tab': '\t', 'w:br': '\n', 'w:cr': '\n', 'w:noBreakHyphen': '-', 'w:softHyphen': '' };
const plainRunParts = new Set(['w:rPr', 'w:t', 'w:lastRenderedPageBreak', ...Object.keys(runText)]);
const markers = new Set(['w:bookmarkStart', 'w:bookmarkEnd']);
const plainParagraphParts = new Set(['w:pPr', 'w:r', 'w:proofErr', ...markers]);
const trackedChange = /^w:(?:ins|del|moveFrom|moveTo|\w+Change)$/;

const nodeText = (doc: Xml, node: XmlNode): string => node.name === 'w:t' ? decode(doc.xml.slice(node.openEnd, node.closeStart)) : runText[node.name]
  ?? (['w:p', 'w:pPr', 'w:rPr', 'w:del', 'w:moveFrom', 'mc:Fallback'].includes(node.name) ? '' : node.children.map(item => nodeText(doc, item)).join(''));
const paragraphText = (doc: Xml, node: XmlNode) => node.children.map(item => nodeText(doc, item)).join('');

function readStyles(xml?: string) {
  const styles = new Map<string, Style>();
  const doc = xml ? parse(xml) : undefined;
  if (doc) for (const node of doc.nodes) {
    const id = node.name === 'w:style' ? attribute(doc, node, 'styleId') : undefined;
    if (!id) continue;
    const properties = child(node, 'w:pPr'), numbering = child(child(properties, 'w:numPr'), 'w:numId'), name = attribute(doc, child(node, 'w:name'), 'val') ?? '';
    // Word keeps the English built-in name in the file even when the interface and the style id are German.
    styles.set(id, {
      basedOn: attribute(doc, child(node, 'w:basedOn'), 'val'),
      heading: /^(?:heading \d|title|subtitle)$/i.test(name) || Number(attribute(doc, child(properties, 'w:outlineLvl'), 'val') ?? 9) < 9,
      bullet: numbering ? attribute(doc, numbering, 'val') !== '0' : /^list (?:bullet|number)/i.test(name), bold: enabled(doc, child(child(node, 'w:rPr'), 'w:b')),
    });
  }
  return (id: string | undefined, key: 'heading' | 'bullet' | 'bold') => {
    for (let depth = 0; id && depth < 10; depth++) { const style = styles.get(id); if (style?.[key]) return true; id = style?.basedOn; }
    return false;
  };
}

const email = /[\w.+-]+@[\w-]+\.[\w.-]+/, link = /\b(?:https?:\/\/|www\.)\S+|\b(?:linkedin|github|gitlab|xing|kaggle)\.(?:com|io|de)\b\S*/i;
const phone = /(?:\+|\b00)\d[\d\s()\/.-]{6,}\d|\b0\d{2,4}[\s\/-]?\d{3,}(?:[\s-]?\d{2,})*\b/;
const address = /(?:^|[,|·•\t]\s*)(?:D-)?\d{5}\s+\p{Lu}\p{L}+|\p{Lu}\p{Ll}+(?:straße|strasse|str\.|gasse|allee|weg|platz)\s*\d+|\b(?:Straße|Strasse|Allee|Weg|Ring|Street|Avenue|Road)\s+\d+\b|\b\d+\s+\p{Lu}\p{L}+\s+(?:Street|Avenue|Road)\b/u;
const personal = /^\W*(?:tel(?:efon|ephone)?|phone|mobil(?:e|telefon)?|handy|e-?mail|address|adresse|anschrift|wohnort|date of birth|birth ?(?:date|place)|born|geboren|geburts(?:datum|ort)|nationality|staatsangehörigkeit|marital status|familienstand)\b/i;
/** Contact and personal lines: never edited, never sent to the writer. */
export const isContact = (text: string) => email.test(text) || link.test(text) || phone.test(text) || address.test(text) || personal.test(text);

const typedBullet = /^[•·▪●◦○■□➢➤✓*–—-]\s*(?=\S)/;
const range = /(?:(?:\d{1,2}|\p{L}{3,9}\.?)[.\/ ]\s?)?(?:19|20)\d{2}\s*(?:[–—-]|to|bis)\s*(?:(?:\d{1,2}|\p{L}{3,9}\.?)[.\/ ]\s?)?(?:(?:19|20)\d{2}|present|today|now|current|ongoing|heute|jetzt|laufend)|\b(?:since|seit)\s+(?:(?:\d{1,2}|\p{L}{3,9}\.?)[.\/ ]\s?)?(?:19|20)\d{2}/iu;
const singleDate = /(?:^|\t)\s*(?:(?:\d{1,2}|\p{L}{3,9}\.?)[.\/ ]\s?)?(?:19|20)\d{2}\s*(?:$|\t)/u;
const organisation = /\b(?:GmbH|AG|KG|SE|UG|e\.\s?V|Inc|Ltd|LLC|Universit(?:y|ät)|Institute?|Hochschule|College|School|Schule|Gymnasium|Campus|Klinikum|M\.?\s?Sc|B\.?\s?Sc|M\.?\s?A|B\.?\s?A|Bachelor|Master|Ph\.?D)\b/;
const leadPattern = /^[^:\n\t]{1,40}:/;

/** Lines whose wording is a fixed fact or part of the layout: labels, employers, periods. */
function isFixedLine(text: string, bullet: boolean, bold: boolean) {
  const body = text.replace(typedBullet, '').trim(), words = body.split(/\s+/).filter(word => /[\p{L}\p{N}]/u.test(word)).length;
  const items = body.split(/[,;|•·]/).filter(item => item.trim()).length;
  if (body.includes('\t')) {
    // A label column ("Tools:<TAB>Python, SQL") may change; "Role<TAB>2023 – 2024" and "Employer<TAB>City" may not.
    const [label, ...rest] = body.split(/\t+/), value = rest.join(' ').trim();
    if (rest.length !== 1 || range.test(body) || singleDate.test(body) || label.trim().split(/\s+/).length > 4) return true;
    return value.split(/\s+/).length < 4 && value.split(/[,;|]/).length < 3;
  }
  if (range.test(body) && words <= (bullet ? 8 : 15) && !/[.!]$/.test(body)) return true;
  if (bullet) return words < 3 && items < 2;
  if ((bold || body === body.toUpperCase()) && words <= 12) return true;
  const lead = body.match(leadPattern)?.[0];
  if (lead && lead.split(/\s+/).length <= 4 && body.length > lead.length) return false;
  if (/[.!]$/.test(body) && words >= 5) return false;
  if (organisation.test(body) && words <= 12) return true;
  return words < 8 && items < 3;
}

function load(documentXml: string, stylesXml?: string) {
  const doc = parse(documentXml), style = readStyles(stylesXml);
  let first = true;
  if (!doc.nodes.some(node => node.name === 'w:body')) throw unreadable();
  return { doc, paragraphs: doc.nodes.filter(node => node.name === 'w:p').map((node, index) => {
    const text = paragraphText(doc, node), properties = child(node, 'w:pPr'), all = inside(node), outer = ancestors(node);
    const styleId = attribute(doc, child(properties, 'w:pStyle'), 'val'), numbering = child(child(properties, 'w:numPr'), 'w:numId');
    const runs = node.children.filter(item => item.name === 'w:r'), texts = runs.filter(run => nodeText(doc, run).trim());
    const bullet = numbering ? attribute(doc, numbering, 'val') !== '0' : style(styleId, 'bullet') || typedBullet.test(text.trim());
    const bold = !!texts.length && texts.every(run => { const own = child(child(run, 'w:rPr'), 'w:b'); return own ? enabled(doc, own) : style(styleId, 'bold'); });
    const outline = child(properties, 'w:outlineLvl');
    const simple = node.children.every(item => plainParagraphParts.has(item.name)) && runs.every(run => run.children.every(item => plainRunParts.has(item.name)
      && !(item.name === 'w:br' && !['textWrapping', undefined].includes(attribute(doc, item, 'type')))))
      && !all.some(item => trackedChange.test(item.name) || item.name === 'w:sectPr' || item.name === 'w:vanish' || item.name === 'w:webHidden')
      && !outer.some(item => trackedChange.test(item.name) || item.name === 'w:txbxContent' || item.name === 'mc:AlternateContent'
        || item.name === 'w:sdt' && inside(child(item, 'w:sdtPr') ?? item).some(setting => ['w:dataBinding', 'w15:dataBinding', 'w:lock', 'w:docPartObj', 'w:showingPlcHdr'].includes(setting.name))
        || item.name === 'w:tr' && !!child(item, 'w:trPr')?.children.some(change => trackedChange.test(change.name)));
    const heading = style(styleId, 'heading') || !!outline && Number(attribute(doc, outline, 'val') ?? 9) < 9;
    // The first line is the name (with or without a job title), also when it is long.
    const title = first && !!text.trim() && !bullet && text.trim().split(/\s+/).length <= 12;
    if (text.trim()) first = false;
    return { index, node, text, editable: simple && !heading && !title && !!text.trim() && !isContact(text) && !isFixedLine(text.trim(), bullet, bold) };
  }) };
}

async function open(buffer: Buffer) {
  await inspectDocx(buffer);
  const documentXml = await readPart(buffer, 'word/document.xml'), stylesXml = await readPart(buffer, 'word/styles.xml');
  // A changed character after decoding means the part is not UTF-8, and writing it back would damage it.
  if (!documentXml || documentXml.includes('\ufffd') || documentXml.includes('\0')) throw unreadable();
  return load(documentXml, stylesXml?.includes('\0') ? undefined : stylesXml);
}

/** Every paragraph of the CV in document order; `index` addresses it in `applyCvEdits`. */
export async function cvParagraphs(buffer: Buffer): Promise<CvParagraph[]> {
  return (await open(buffer)).paragraphs.map(({ index, text, editable }) => ({ index, text: text.trim(), editable }));
}

const squash = (value: string) => value.replace(/\s+/g, ' ').trim();
/** Length of `lead` at the start of `text`, tolerating case and other whitespace; 0 when it does not start that way. */
function leadLength(text: string, lead: string) {
  const words = squash(lead).split(' ').map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
  return words ? text.match(new RegExp(`^${words}(?![\\p{L}\\p{N}])`, 'iu'))?.[0].length ?? 0 : 0;
}

function rewrite(doc: Xml, node: XmlNode, value: string) {
  const whole = paragraphText(doc, node), w = doc.prefix;
  // Indentation and a typed bullet ("•<TAB>") belong to the layout and are copied, whatever the new text starts with.
  const indent = whole.match(/^\s*/)![0], prefix = indent + (whole.slice(indent.length).match(typedBullet)?.[0] ?? ''), original = whole.slice(prefix.length).trim();
  let text = clean(value).trim();
  if (prefix !== indent) text = text.replace(typedBullet, '');
  if (!original.includes('\n')) text = text.replace(/\s*\n\s*/g, ' ');
  if (!original.includes('\t')) text = text.replace(/\t+/g, ' ');
  const label = original.match(/^([^\t]+)\t+/);
  if (label && !text.includes('\t')) { const length = leadLength(text, label[1]); if (length) text = `${text.slice(0, length)}\t${text.slice(length).trimStart()}`; }

  // Neighbouring runs that look the same are one span; Word splits runs for spelling and language too.
  const parts: { format: string; text: string }[] = [], spans: { format: string; look: string; text: string }[] = [];
  let skip = prefix.length;
  for (const run of node.children.filter(item => item.name === 'w:r')) {
    const format = source(doc, child(run, 'w:rPr')), look = format.replace(/<[^>]*?(?:lang|noProof)\b[^>]*>/g, '').replace(/<\/?[\w.-]*:?rPr\s*\/?>/g, '');
    const all = nodeText(doc, run), content = all.slice(skip), last = spans.at(-1);
    if (skip && all) parts.push({ format, text: all.slice(0, skip) });
    skip = Math.max(0, skip - all.length);
    if (last && (last.look === look || !content.trim())) last.text += content;
    else if (content) spans.push({ format, look, text: content });
  }
  if (spans.length > 1 && !spans[0].text.trim()) { spans[1].text = spans[0].text + spans[1].text; spans.shift(); }
  const dominant = (list: typeof spans) => {
    const total = new Map<string, number>();
    for (const span of list) total.set(span.look, (total.get(span.look) ?? 0) + span.text.trim().length);
    const look = [...total].sort((left, right) => right[1] - left[1])[0]?.[0];
    return list.findIndex(span => span.look === look);
  };
  const labelled = spans.length > 1 && (/:\s*$/.test(spans[0].text) || /^\s*[:\t]/.test(spans[1].text));
  const main = labelled ? 1 + dominant(spans.slice(1)) : Math.max(0, dominant(spans));
  if (main > 0) {
    const [first] = spans, newLead = text.match(leadPattern)?.[0];
    // "Tools: …" rewritten as "Languages: …" is still a labelled line, so the new label takes the old one's look.
    const length = leadLength(text, first.text.trim()) || (labelled && leadPattern.test(original) && newLead ? newLead.length - (/:\s*$/.test(first.text) ? 0 : 1) : 0);
    if (length) { parts.push({ format: first.format, text: text.slice(0, length) }); text = text.slice(length); }
  }
  parts.push({ format: spans[main]?.format ?? '', text });
  const content = parts.filter(part => part.text).map(part => `<${w}r>${part.format}${part.text.split(/([\t\n])/).filter(Boolean).map(piece =>
    piece === '\t' ? `<${w}tab/>` : piece === '\n' ? `<${w}br/>` : `<${w}t xml:space="preserve">${escape(piece)}</${w}t>`).join('')}</${w}r>`).join('');
  let output = doc.xml.slice(node.start, node.openEnd), position = node.openEnd, written = false;
  for (const item of node.children) {
    output += doc.xml.slice(position, item.start);
    if (item.name === 'w:r') { if (!written) output += content; written = true; }
    else if (item.name !== 'w:proofErr') output += source(doc, item);
    position = item.end;
  }
  return output + doc.xml.slice(position, node.end);
}

/** Returns the user's own CV with only the named paragraphs changed; every other part of the file is copied as it is. */
export async function applyCvEdits(buffer: Buffer, edits: DocxEdit[]): Promise<Buffer> {
  const { doc, paragraphs } = await open(buffer);
  if (!edits.length) return Buffer.from(buffer);
  const byIndex = new Map<number, DocxEdit>();
  for (const edit of edits) {
    if (!paragraphs[edit.paragraph]?.editable) throw new AppError(400, 'One change points to a line of your CV that Karva must not edit.');
    if (byIndex.has(edit.paragraph)) throw new AppError(400, 'One line of your CV has two changes. Keep only one.');
    if (edit.action === 'rewrite' && !clean(edit.text).trim()) throw new AppError(400, 'A changed line of your CV is empty. Write a text or remove the line.');
    byIndex.set(edit.paragraph, edit);
  }
  const removed = new Set(paragraphs.filter(item => byIndex.get(item.index)?.action === 'remove').map(item => item.node));
  const block = new Set(['w:p', 'w:tbl', 'w:sdt', 'w:sectPr']);
  /** Word needs a paragraph at the end of every table cell, and joins two tables that touch. An empty line stands in there. */
  const needsPlaceholder = (node: XmlNode) => {
    const siblings = node.parent!.children.filter(item => block.has(item.name)), at = siblings.indexOf(node);
    const before = siblings.slice(0, at).findLast(item => !removed.has(item)), after = siblings.slice(at + 1).find(item => !removed.has(item));
    return !removed.has(siblings[at + 1]) && (!after || after.name === 'w:sectPr' ? before?.name !== 'w:p' : before?.name === 'w:tbl' && after.name === 'w:tbl');
  };
  let output = '', position = 0;
  for (const { index, node } of paragraphs) {
    const edit = byIndex.get(index);
    if (!edit) continue;
    output += doc.xml.slice(position, node.start) + (edit.action === 'rewrite' ? rewrite(doc, node, edit.text)
      // A bookmark may start here and end in another paragraph, so its tags stay behind.
      : node.children.filter(item => markers.has(item.name)).map(item => source(doc, item)).join('') + (needsPlaceholder(node) ? `<${doc.prefix}p/>` : ''));
    position = node.end;
  }
  output += doc.xml.slice(position);
  return writeZip((await readZip(buffer)).map(entry => entry.name.toString() === 'word/document.xml' ? packed('word/document.xml', output, entry.date, entry.time) : entry));
}

// ---- Letter ----

const office = 'http://schemas.openxmlformats.org', header = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

export function letterDate(date: Date, language: Language) {
  return new Intl.DateTimeFormat(language === 'German' ? 'de-DE' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Berlin' }).format(date);
}

/** One A4 page with a quiet heading; the same clean layout for every letter. */
export function letterDocx(options: { letter: Draft['letter']; language: Language; name: string; contact: string[]; company: string; date: Date }): Buffer {
  const { letter, language, date } = options, name = squash(options.name), day = letterDate(date, language);
  // Set on every run as well: some viewers (Quick Look on a Mac) ignore the document default.
  const arial = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Arial" w:cs="Arial"/>';
  const paragraph = (style: string, text: string) => `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr>${text.split('\n').map((line, index) =>
    `<w:r><w:rPr>${arial}</w:rPr>${index ? '<w:br/>' : ''}<w:t xml:space="preserve">${escape(line.replace(/\s+/g, ' ').trim())}</w:t></w:r>`).join('')}</w:p>`;
  // The name follows the closing anyway, so a closing that already contains it would show it twice.
  const closing = letter.closing.split('\n').map(line => line.trim()).filter(line => line && line.toLowerCase() !== name.toLowerCase()).join('\n');
  const contact = options.contact.map(squash).filter(Boolean).join('  ·  ');
  const body = [
    paragraph('Name', name), ...(contact ? [paragraph('Contact', contact)] : []), paragraph('LetterDate', day),
    ...(options.company.trim() ? [paragraph('Recipient', options.company.trim())] : []), paragraph('Subject', letter.subject), paragraph('BodyText', letter.greeting),
    ...letter.paragraphs.map(item => paragraph('BodyText', item.text)), ...(closing ? [paragraph('Closing', closing)] : []), paragraph('Signature', name),
  ].join('');
  const style = (id: string, title: string, properties: string, run = '') => `<w:style w:type="paragraph" w:customStyle="1" w:styleId="${id}"><w:name w:val="${title}"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr>${properties}</w:pPr>${run ? `<w:rPr>${run}</w:rPr>` : ''}</w:style>`;
  const styles = `${header}<w:styles xmlns:w="${office}/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr>${arial}<w:color w:val="1F2328"/><w:sz w:val="21"/><w:szCs w:val="21"/><w:lang w:val="${language === 'German' ? 'de-DE' : 'en-GB'}"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="288" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`
    + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
    + style('Name', 'Letter Name', '<w:spacing w:after="50" w:line="240" w:lineRule="auto"/>', '<w:spacing w:val="6"/><w:sz w:val="32"/><w:szCs w:val="32"/>')
    + style('Contact', 'Letter Contact', '<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="7" w:color="C9CED6"/></w:pBdr><w:spacing w:line="240" w:lineRule="auto"/>', '<w:color w:val="59616C"/><w:sz w:val="18"/><w:szCs w:val="18"/>')
    + style('LetterDate', 'Letter Date', '<w:spacing w:before="360" w:after="160"/>', '<w:color w:val="59616C"/>')
    + style('Recipient', 'Letter Recipient', '<w:spacing w:after="0"/>')
    + style('Subject', 'Letter Subject', '<w:keepNext/><w:spacing w:before="300" w:after="200"/>', '<w:b/><w:bCs/>')
    + style('BodyText', 'Letter Text', '<w:widowControl/><w:spacing w:after="170"/>')
    + style('Closing', 'Letter Closing', '<w:keepNext/><w:spacing w:before="210" w:after="0"/>')
    + style('Signature', 'Letter Signature', '<w:spacing w:before="280"/>') + '</w:styles>';
  const document = `${header}<w:document xmlns:w="${office}/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1361" w:bottom="1021" w:left="1361" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const stamp = `${date.toISOString().slice(0, 19)}Z`, relation = (id: number, type: string, target: string) => `<Relationship Id="rId${id}" Type="${type}" Target="${target}"/>`;
  const parts: [string, string][] = [
    ['[Content_Types].xml', `${header}<Types xmlns="${office}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`],
    ['_rels/.rels', `${header}<Relationships xmlns="${office}/package/2006/relationships">${relation(1, `${office}/officeDocument/2006/relationships/officeDocument`, 'word/document.xml')}${relation(2, `${office}/package/2006/relationships/metadata/core-properties`, 'docProps/core.xml')}</Relationships>`],
    ['word/document.xml', document], ['word/styles.xml', styles],
    ['word/_rels/document.xml.rels', `${header}<Relationships xmlns="${office}/package/2006/relationships">${relation(1, `${office}/officeDocument/2006/relationships/styles`, 'styles.xml')}</Relationships>`],
    ['docProps/core.xml', `${header}<cp:coreProperties xmlns:cp="${office}/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${escape(squash(letter.subject))}</dc:title><dc:creator>${escape(name)}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${stamp}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${stamp}</dcterms:modified></cp:coreProperties>`],
  ];
  const zipDate = Math.max(0, date.getFullYear() - 1980) << 9 | date.getMonth() + 1 << 5 | date.getDate(), zipTime = date.getHours() << 11 | date.getMinutes() << 5 | date.getSeconds() >> 1;
  return writeZip(parts.map(([part, content]) => packed(part, content, zipDate, zipTime)));
}
