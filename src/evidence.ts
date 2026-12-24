const normalize = (text: string) => text.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
export const containsQuote = (text: string, quote: string) => normalize(text).includes(normalize(quote));

export function findEvidence(text: string, quote: string) {
  const words = quote.trim().split(/\s+/);
  if (!words[0]) return;
  const pattern = words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
  const matches = text.matchAll(new RegExp(pattern, 'giu'));
  const { value } = matches.next();
  if (!value || !matches.next().done) return;
  const start = value.index;
  return { start, end: start + value[0].length, text: value[0] };
}
