import type { KeysSaved, KeySite } from './jobs.ts';

const name = 'karva-keys-saved';
let memory: KeysSaved = {};
/** Only when a key was changed, never the key: errors of an earlier search belong to the old key, also after a reload. */
export function keysSaved(): KeysSaved {
  try { return { ...memory, ...JSON.parse(localStorage.getItem(name) ?? '{}') as KeysSaved }; } catch { return memory; }
}
export function keySaved(site: KeySite, at = new Date().toISOString()) {
  memory = { ...keysSaved(), [site]: at };
  try { localStorage.setItem(name, JSON.stringify(memory)); } catch { /* Known for this visit only. */ }
}
