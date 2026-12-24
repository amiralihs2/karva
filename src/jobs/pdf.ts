import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AppError } from '../domain.ts';
import { prepareDataDir } from '../storage.ts';
import type { PromptKind } from './types.ts';

/** Runs one program without a shell and gives back what it printed. A failure carries the text of its error output. */
export type Run = (command: string, args: string[], options: { timeout: number; signal?: AbortSignal }) => Promise<string>;
export type PdfOptions = { run?: Run; platform?: string; installed?: () => boolean; /** Milliseconds before a waiting Word is brought to the front; two and a half times as long when Karva had to start Word. */ patience?: number };
export type PdfRequest = {
  /** Draft id and revision name exactly one text, because an approved version never changes. */
  id: string; revision: number; kind: PromptKind; docx: Buffer;
  /** Texts that must stand in the finished file. */
  expected: string[];
};

const second = 1000, word = 'com.microsoft.Word';
const runProgram: Run = (command, args, { timeout, signal }) => new Promise((resolve, reject) => {
  execFile(command, args, { timeout, signal, maxBuffer: 20 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => error ? reject(new Error(`${error.killed ? 'timed out ' : ''}${stderr}`)) : resolve(stdout));
});
const installed = () => ['/Applications', join(homedir(), 'Applications')].some(folder => existsSync(join(folder, 'Microsoft Word.app')));

// Everything variable reaches a script as an argument and never becomes part of its text.
/** Asking whether Word runs neither starts it nor needs a permission. */
const runningScript = `application id "${word}" is running`;
/** Waits for exactly our document, however many others are open, and saves only that one. */
const saveScript = `on run argv
  set wanted to item 1 of argv
  with timeout of 60 seconds
    tell application id "${word}"
      repeat 200 times
        try
          if exists document wanted then exit repeat
        on error problem number code
          if code is -1743 or code is -1712 then error problem number code
        end try
        delay 0.25
      end repeat
      save as document wanted file name (item 2 of argv) file format format PDF
    end tell
  end timeout
end run`;
/** Closes our own documents by name. Word quits only when Karva started it and nothing else is open in it. */
const closeScript = `on run argv
  if application id "${word}" is not running then return "closed"
  with timeout of 10 seconds
    tell application id "${word}"
      repeat with position from 2 to count of argv
        set wanted to item position of argv
        if exists document wanted then close document wanted saving no
      end repeat
      if item 1 of argv is "quit" and (count of documents) is 0 then quit
    end tell
  end timeout
  return "closed"
end run`;
const readScript = `ObjC.import('Quartz');
function run(argv) {
  const file = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[0]));
  return file.isNil() ? '{"pages":0,"text":""}' : JSON.stringify({ pages: Number(file.pageCount), text: ObjC.unwrap(file.string) || '' });
}`;

const missing = 'Karva makes PDF files with Microsoft Word for Mac, and Word is not installed here. Download the Word file instead.';
const refused = 'macOS does not let Karva use Microsoft Word. Open System Settings → Privacy & Security → Automation, find Karva (or Terminal, if you started Karva there) and switch on Microsoft Word. Then try again. If Karva is not in that list, run “npm run mac:app” once and open Karva again.';
const waiting = 'Word waited for an answer and did not finish the PDF. Try again and watch the Word window that comes to the front: if it asks for access to a file or folder, click Select, then Grant Access. If macOS asks whether Karva may control Microsoft Word, click Allow. This is needed only once.';
const failed = 'Word could not make the PDF. Open Word once and check that it shows no message, for example about your licence. Then try again, or download the Word file.';
const incomplete = 'The PDF that Word made is not complete, so Karva did not keep it. Try again, or download the Word file and save it as PDF in Word.';
const isPdf = (file: Buffer) => file.length > 100 && file.subarray(0, 5).toString('latin1') === '%PDF-';

const letters = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** Line ends, hyphens and ligatures differ in a PDF, and a page can end inside a paragraph, so a text may also be there in pieces. */
export function holdsText(pdfText: string, expected: string[]) {
  const all = letters(pdfText);
  return all.length > 30 && expected.every(text => {
    if (all.includes(letters(text))) return true;
    const words = text.split(/\s+/).map(letters).filter(part => part.length > 3);
    return words.length > 0 && words.filter(part => all.includes(part)).length >= words.length * 0.9;
  });
}

const cached = /^([0-9a-f-]{36})\.(\d+)\.(cv|letter)\.(\d+)\.pdf$/;
/**
 * Makes PDF files with the user's own Microsoft Word, so the layout is exactly the one Word shows.
 * Finished files stay in a private folder, so the version the user sent can be downloaded again unchanged.
 */
export class PdfMaker {
  private readonly run: Run;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly closing = new AbortController();
  /** Documents Word could not close yet, for example because it was showing a question. */
  private open = new Set<string>();
  private startedWord = false;
  constructor(private readonly dataDir: string, private readonly options: PdfOptions = {}) { this.run = options.run ?? runProgram; }
  private get folder() { return join(this.dataDir, 'pdf'); }
  /** Always the same folder: Word remembers the access the user granted to it. */
  private get exchange() { return join(this.folder, 'word'); }
  get ready() { return (this.options.platform ?? process.platform) === 'darwin' && (this.options.installed ?? installed)(); }

  private async files() {
    return (await readdir(this.folder).catch(() => [] as string[])).flatMap(name => { const [, id, revision, kind, pages] = cached.exec(name) ?? []; return id ? [{ name, id, revision: Number(revision), kind: kind as PromptKind, pages: Number(pages) }] : []; });
  }
  /** Page counts of the finished files, once both were made for this revision. */
  async pages(id: string, revision: number) {
    const own = (await this.files()).filter(file => file.id === id && file.revision === revision), of = (kind: PromptKind) => own.find(file => file.kind === kind)?.pages;
    const cvPages = of('cv'), letterPages = of('letter');
    return cvPages && letterPages ? { cvPages, letterPages } : undefined;
  }
  /** Deletes finished files nobody needs again. */
  async prune(keep: (id: string) => boolean) { for (const { name, id } of await this.files()) if (!keep(id)) await rm(join(this.folder, name), { force: true }); }

  private async finished({ id, revision, kind }: PdfRequest) {
    const known = (await this.files()).find(file => file.id === id && file.revision === revision && file.kind === kind);
    if (!known) return;
    const path = join(this.folder, known.name), content = (await lstat(path)).isFile() ? await readFile(path) : Buffer.alloc(0);
    if (isPdf(content)) return content;
    await rm(path, { force: true });
  }
  /** One file at a time: Word is a single program, and a second request for the same file gets the finished one. */
  make(request: PdfRequest): Promise<Buffer> {
    const result = this.queue.then(async () => await this.finished(request) ?? this.convert(request));
    this.queue = result.catch(() => {});
    return result;
  }
  private async convert({ id, revision, kind, docx, expected }: PdfRequest) {
    if (!this.ready) throw new AppError(409, missing);
    const { signal } = this.closing;
    if (signal.aborted) throw new AppError(409, 'Karva is closing.');
    for (const folder of [this.folder, this.exchange]) await prepareDataDir(folder);
    await this.clear();
    const name = `karva-${randomUUID()}`, source = join(this.exchange, `${name}.docx`), target = join(this.exchange, `${name}.pdf`);
    try {
      await writeFile(source, docx, { mode: 0o600, flag: 'wx' });
      const cold = (await this.run('/usr/bin/osascript', ['-e', runningScript], { timeout: 10 * second, signal })).trim() === 'false';
      if (cold) this.startedWord = true;
      this.open.add(`${name}.docx`);
      await this.run('/usr/bin/open', ['-g', '-b', word, source], { timeout: 30 * second, signal });
      // Word asks for access to the folder in its own window, which nobody sees while Word stays in the background.
      const show = setTimeout(() => { this.run('/usr/bin/open', ['-b', word], { timeout: 10 * second, signal }).catch(() => {}); }, (this.options.patience ?? 6 * second) * (cold ? 2.5 : 1));
      try { await this.run('/usr/bin/osascript', ['-e', saveScript, `${name}.docx`, target], { timeout: 90 * second, signal }); } finally { clearTimeout(show); }
      const content = (await lstat(target)).isFile() ? await readFile(target) : Buffer.alloc(0);
      const { pages, text } = isPdf(content) ? JSON.parse(await this.run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', readScript, target], { timeout: 20 * second, signal })) as { pages: number; text: string } : { pages: 0, text: '' };
      if (!(pages > 0) || !holdsText(text, expected)) throw new AppError(502, incomplete);
      const temporary = join(this.folder, `.${name}.tmp`);
      await writeFile(temporary, content, { mode: 0o600, flag: 'wx' });
      await rename(temporary, join(this.folder, `${id}.${revision}.${kind}.${pages}.pdf`));
      return content;
    } catch (error) {
      if (signal.aborted) throw new AppError(409, 'Karva is closing.');
      if (error instanceof AppError) throw error;
      const reason = error instanceof Error ? error.message : '';
      // Shown words only; the output of the programs can contain private paths.
      throw new AppError(502, /-1743\b/.test(reason) ? refused : /timed out|-1712\b|-1728\b/.test(reason) ? waiting : failed);
    } finally { await this.clear(); }
  }
  /** Also runs after a failure or while Karva closes, so no private copy and no document of ours stays behind. */
  private async clear() {
    if (this.open.size) {
      const closed = await this.run('/usr/bin/osascript', ['-e', closeScript, this.startedWord ? 'quit' : 'stay', ...this.open], { timeout: 12 * second }).then(() => true, () => false);
      if (closed) { this.open.clear(); this.startedWord = false; }
    }
    for (const name of await readdir(this.exchange).catch(() => [] as string[])) if (/^~?\$?.*\.(?:docx|pdf)$/.test(name)) await rm(join(this.exchange, name), { force: true }).catch(() => {});
  }
  /** Tries once more to close a document that Word could not close before. */
  async close() { this.closing.abort(); await this.queue; if (this.open.size) await this.clear(); }
}
