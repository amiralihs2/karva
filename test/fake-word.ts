import { readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import mammoth from 'mammoth';
import type { PdfOptions, Run } from '../src/jobs/pdf.ts';

/** Stands in for Word, `open` and `osascript`: documents live in memory and a "PDF" keeps the text of its DOCX. No program is ever started. */
export function fakeWord() {
  const state = {
    installed: true, running: false, documents: [] as string[], calls: [] as string[], quits: 0, busy: 0, most: 0,
    /** Set by a test: an error text for the save step, or another text for the finished file. */
    fail: undefined as string | undefined, text: undefined as string | undefined, content: undefined as string | undefined, stuck: false, hold: undefined as Promise<void> | undefined,
  };
  let folder = '';
  const texts = new Map<string, string>();
  const run: Run = async (command, args, { signal }) => {
    signal?.throwIfAborted();
    state.most = Math.max(state.most, ++state.busy);
    try {
      if (command === '/usr/bin/open' && !args.includes('-g')) { state.calls.push('show'); return ''; }
      if (command === '/usr/bin/open') { state.calls.push('open'); state.running = true; folder = dirname(args.at(-1)!); state.documents.push(basename(args.at(-1)!)); return ''; }
      if (command !== '/usr/bin/osascript') throw new Error('unknown program');
      const script = args[args.indexOf('-e') + 1], values = args.slice(args.indexOf('-e') + 2);
      if (script.includes('PDFDocument')) { state.calls.push('read'); return JSON.stringify({ pages: 2, text: state.text ?? texts.get(values[0]) ?? '' }); }
      if (script.includes('save as')) {
        state.calls.push('save');
        await state.hold;
        signal?.throwIfAborted();
        if (state.fail) throw new Error(state.fail);
        if (!state.documents.includes(values[0])) throw new Error('error -1728');
        texts.set(values[1], (await mammoth.extractRawText({ buffer: await readFile(join(folder, values[0])) })).value);
        await writeFile(values[1], state.content ?? `%PDF-1.7 ${values[1]} ${'x'.repeat(200)}`);
        return '';
      }
      if (script.includes('close document')) {
        state.calls.push('close');
        if (state.stuck) throw new Error('timed out ');
        state.documents = state.documents.filter(name => !values.slice(1).includes(name));
        if (values[0] === 'quit' && !state.documents.length) { state.running = false; state.quits++; }
        return 'closed\n';
      }
      return `${state.running}\n`;
    } finally { state.busy--; }
  };
  return { state, options: { run, platform: 'darwin', installed: () => state.installed } satisfies PdfOptions };
}
