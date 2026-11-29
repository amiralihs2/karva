import { createHash, randomUUID } from 'node:crypto';
import { readFile, lstat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import yauzl from 'yauzl';
import mammoth from 'mammoth';
import { AppError, type CvDocument } from './domain.ts';
import { z } from 'zod';
import { readJson } from './storage.ts';

export const maxCvBytes = 5 * 1024 * 1024;
export const maxCvCharacters = 40_000;

export async function inspectDocx(buffer: Buffer) {
  if (!buffer.length || buffer.length > maxCvBytes) throw new AppError(400, 'Choose a DOCX file smaller than 5 MB.');
  await new Promise<void>((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true, validateEntrySizes: true }, (error, zip) => {
      if (error || !zip) { reject(new AppError(400, 'This file is not a readable DOCX document.')); return; }
      let count = 0, expanded = 0, actualExpanded = 0, hasDocument = false, hasTypes = false;
      const names = new Set<string>();
      const fail = () => { zip.close(); reject(new AppError(400, 'This DOCX contains unsupported or oversized content.')); };
      zip.on('error', fail);
      zip.on('entry', entry => {
        count++; expanded += entry.uncompressedSize;
        if (count > 1000 || expanded > 25 * 1024 * 1024 || names.has(entry.fileName) || /(^|\/)\.\.(\/|$)|^\//.test(entry.fileName) || (entry.generalPurposeBitFlag & 1) || /vbaProject\.bin$/i.test(entry.fileName)) { fail(); return; }
        names.add(entry.fileName);
        hasDocument ||= entry.fileName === 'word/document.xml'; hasTypes ||= entry.fileName === '[Content_Types].xml';
        // Verify actual decompressed sizes before handing the package to the text reader.
        // Header-only checks cannot bound an archive with forged size metadata.
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) { fail(); return; }
          stream.on('error', fail);
          stream.on('data', chunk => {
            actualExpanded += chunk.length;
            if (actualExpanded > 25 * 1024 * 1024) { stream.destroy(); fail(); }
          });
          stream.on('end', () => zip.readEntry());
        });
      });
      zip.on('end', () => { zip.close(); hasDocument && hasTypes ? resolve() : reject(new AppError(400, 'Choose a Word DOCX file.')); });
      zip.readEntry();
    });
  });
}

export async function readCv(buffer: Buffer, filename: string): Promise<CvDocument> {
  if (!filename.toLowerCase().endsWith('.docx')) throw new AppError(400, 'CV import currently supports DOCX files.');
  await inspectDocx(buffer);
  let text: string;
  try { text = (await mammoth.extractRawText({ buffer })).value.replace(/\r\n/g, '\n').trim(); }
  catch { throw new AppError(400, 'This DOCX could not be read. Try saving it again in Word.'); }
  if (text.length < 30) throw new AppError(400, 'This document has too little readable text.');
  if (text.length > maxCvCharacters) throw new AppError(400, 'This CV is too long for one analysis. Use a shorter CV.');
  return { id: randomUUID(), filename: filename.split(/[\\/]/).at(-1)!.replace(/[\x00-\x1f]/g, '').slice(0, 200), sha256: createHash('sha256').update(buffer).digest('hex'), text, characters: text.length, createdAt: new Date().toISOString() };
}

export async function suppliedCv(dir: string): Promise<Buffer | undefined> {
  const path = join(dir, 'documents/templates/cv-source.docx');
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxCvBytes) return undefined;
    return await readFile(path);
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
}

export async function confirmedEducation(doc: CvDocument, dir: string) {
  const manifest = await readJson('documents/manifest.json', dir) as { templates?: { cv?: { sha256?: string } } } | undefined;
  // A confirmation belongs only to the exact supplied CV, never to another user's upload.
  if (manifest?.templates?.cv?.sha256 !== doc.sha256) return undefined;
  const confirmation = await readJson('documents/user-confirmations.json', dir) as { education?: { degree?: string; status?: string; userWording?: string } } | undefined;
  return confirmation?.education?.status === 'in_progress' ? { degree: confirmation.education.degree ?? 'M.Sc.', status: 'in_progress' as const, evidence: confirmation.education.userWording ?? 'Still studying' } : undefined;
}

const cvPreviewIndex = z.object({
  sourceSha256: z.string(), pdfSha256: z.string(), pages: z.array(z.string()).min(1),
  filename: z.string().refine(name => name === basename(name) && name.endsWith('.pdf')),
});

export async function suppliedCvPreview(doc: CvDocument, dir: string) {
  const index = cvPreviewIndex.safeParse(await readJson('documents/cv-preview.json', dir));
  if (!index.success || index.data.sourceSha256 !== doc.sha256) return;
  const pdf = await readFile(join(dir, 'documents/exports', index.data.filename)).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!pdf || createHash('sha256').update(pdf).digest('hex') !== index.data.pdfSha256) return;
  return { pdf, pages: index.data.pages };
}
