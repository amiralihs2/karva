import { isoDate } from '../boards.ts';

const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const zones: Record<string, string> = { cet: '+01:00', mez: '+01:00', cest: '+02:00', mesz: '+02:00', est: '-05:00', edt: '-04:00', cst: '-06:00', cdt: '-05:00', mst: '-07:00', mdt: '-06:00', pst: '-08:00', pdt: '-07:00' };

/** Unknown zone names count as UTC: a few hours do not matter for a posting date. */
function build(year: string, month: string, day: string, time = '', zone = '') {
  const at = months.indexOf(month.slice(0, 3).toLowerCase()) + 1 || Number(month), full = year.length === 2 ? `20${year}` : year;
  if (at < 1 || at > 12 || Number(day) < 1 || Number(day) > new Date(Date.UTC(Number(full), at, 0)).getUTCDate()) return;
  const offset = /^[+-]\d{4}$/.test(zone) ? `${zone.slice(0, 3)}:${zone.slice(3)}` : Object.hasOwn(zones, zone.toLowerCase()) ? zones[zone.toLowerCase()] : 'Z';
  const [hour = '0', minute = '00', second = '00'] = time.split(':');
  return isoDate(`${full}-${String(at).padStart(2, '0')}-${day.padStart(2, '0')}T${(hour || '0').padStart(2, '0')}:${minute}:${second}${offset}`);
}

/** Every date format the feeds use: ISO, RFC 822, "Thu Nov 26 00:00:00 UTC 2026", YYYYMMDD and Unix time. Anything else is undefined, never a guess. */
export function anyDate(value: unknown): string | undefined {
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.slice(0, 80).trim() : '';
  const compact = text.match(/^(\d{4})(\d\d)(\d\d)$/);
  if (compact) return build(compact[1]!, compact[2]!, compact[3]!);
  if (/^\d{9,13}(?:\.\d+)?$/.test(text)) return isoDate(Number(text));
  const mail = text.match(/^(?:[a-z]{2,9}\.?,?\s+)?(\d{1,2})\s+([a-z]{3})[a-z]{0,6}\s+(\d{4}|\d\d)(?:\s+(\d{1,2}:\d\d(?::\d\d)?))?(?:\s+([+-]\d{4}|[a-z]{1,5}))?$/i);
  if (mail) return months.includes(mail[2]!.toLowerCase()) ? build(mail[3]!, mail[2]!, mail[1]!, mail[4], mail[5]) : undefined;
  const java = text.match(/^[a-z]{3}\s+([a-z]{3})\s+(\d{1,2})\s+(\d\d:\d\d:\d\d)\s+(?:([a-z]{1,5}|[+-]\d{4})\s+)?(\d{4})$/i);
  if (java) return months.includes(java[1]!.toLowerCase()) ? build(java[5]!, java[1]!, java[2]!, java[3], java[4]) : undefined;
  return isoDate(text);
}

/** When a deadline is over. A date without a time, or with midnight as its time, means the end of that day. */
export function lastMoment(value: unknown): string | undefined {
  const date = anyDate(value);
  return date && (typeof value === 'number' || /\d:\d\d/.test(String(value)) && !/[T ]00:00(?::00)?/.test(String(value)) ? date : new Date(Date.parse(date) + 86_400_000).toISOString());
}
