// Renders design/icon/karva-icon.svg into the macOS .icns and the web touch icon.
// Run with `npm run icon` after changing the SVG; the outputs are committed.
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const root = fileURLToPath(new URL('..', import.meta.url));
const svg = await readFile(join(root, 'design/icon/karva-icon.svg'), 'utf8');
const work = await mkdtemp(join(tmpdir(), 'karva-icon-'));
const master = join(work, 'icon-1024.png');
// Prefer the installed Google Chrome so rendering needs no browser download.
const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
try {
  const page = await browser.newPage({ viewport: { width: 1024, height: 1024 }, deviceScaleFactor: 1 });
  await page.setContent(`<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block}</style>${svg}`);
  await page.locator('svg').screenshot({ path: master, omitBackground: true });
} finally { await browser.close(); }

const iconset = join(work, 'Karva.iconset');
await mkdir(iconset);
for (const size of [16, 32, 128, 256, 512]) {
  for (const scale of [1, 2]) {
    const pixels = size * scale;
    execFileSync('sips', ['-z', String(pixels), String(pixels), master, '--out', join(iconset, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`)], { stdio: 'ignore' });
  }
}
await mkdir(join(root, 'macos'), { recursive: true });
execFileSync('iconutil', ['-c', 'icns', iconset, '-o', join(root, 'macos/Karva.icns')]);
execFileSync('sips', ['-z', '180', '180', master, '--out', join(root, 'web/public/apple-touch-icon.png')], { stdio: 'ignore' });
await rm(work, { recursive: true });
console.log('Wrote macos/Karva.icns and web/public/apple-touch-icon.png');
