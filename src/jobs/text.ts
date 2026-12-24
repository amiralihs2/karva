const named: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ', shy: '', zwnj: '', zwj: '', lrm: '', rlm: '',
  ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„', laquo: '«', raquo: '»', lsaquo: '‹', rsaquo: '›',
  hellip: '…', bull: '•', middot: '·', euro: '€', pound: '£', yen: '¥', cent: '¢', copy: '©', reg: '®', trade: '™', deg: '°', sect: '§', para: '¶',
  plusmn: '±', times: '×', divide: '÷', micro: 'µ', frac12: '½', frac14: '¼', frac34: '¾', sup2: '²', sup3: '³', rarr: '→', larr: '←', le: '≤', ge: '≥', ne: '≠', check: '✓',
  auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', euml: 'ë', iuml: 'ï', Euml: 'Ë', Iuml: 'Ï',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú',
  agrave: 'à', egrave: 'è', igrave: 'ì', ograve: 'ò', ugrave: 'ù', Agrave: 'À', Egrave: 'È', acirc: 'â', ecirc: 'ê', icirc: 'î', ocirc: 'ô', ucirc: 'û',
  atilde: 'ã', otilde: 'õ', ntilde: 'ñ', Ntilde: 'Ñ', ccedil: 'ç', Ccedil: 'Ç', aring: 'å', Aring: 'Å', aelig: 'æ', AElig: 'Æ', oslash: 'ø', Oslash: 'Ø', oelig: 'œ', scaron: 'š', Scaron: 'Š',
};

function decode(text: string) {
  return text.replace(/&(?:#(\d{1,7})|#[xX]([\da-fA-F]{1,6})|([A-Za-z][A-Za-z\d]{1,9}));/g, (whole, decimal?: string, hex?: string, name?: string) => {
    if (name) return Object.hasOwn(named, name) ? named[name]! : whole;
    const code = decimal ? Number(decimal) : parseInt(hex!, 16);
    return code > 0x10ffff || code >= 0xd800 && code <= 0xdfff || code < 32 && code !== 9 && code !== 10 || code >= 127 && code < 160 ? '' : String.fromCodePoint(code);
  });
}
// Escaped markup can also sit next to real markup in the same description.
const escapedTag = /&(?:amp;)*lt;(?=\/?(?:p|div|span|br|ul|ol|li|h[1-6]|strong|b|em|i|u|a|table|tbody|tr|td|th|img|section|article|script|style|iframe|figure|figcaption|video|source|small|sup|sub|font|center|label|button|blockquote|hr|main|header|footer)\b)([^<>]{0,2000}?)&(?:amp;)*gt;/gi;
/** A quoted attribute may contain ">". */
const tag = (name: string) => new RegExp(`<${name}\\b(?:"[^"]*"|'[^']*'|[^<>"'])*>`, 'gi');
const hasTags = (text: string) => /<(?:[a-z!]|\/[a-z])/i.test(text);

/** Readable plain text from a posting's HTML. Every pattern is linear, because the input is untrusted. */
export function htmlToText(html: string): string {
  let text = html.replace(/data:image\/[\w.+-]{1,20};base64,[A-Za-z\d+/=]*/g, '').slice(0, 200_000);
  // Some feeds escape the whole description once more ("&lt;p&gt;").
  for (let round = 0; round < 3 && !hasTags(text) && /&(?:amp;)*lt;/i.test(text); round++) text = decode(text);
  text = text.replace(escapedTag, (_, inner: string) => `<${decode(inner.replace(/&amp;/g, '&'))}>`);
  if (hasTags(text)) {
    text = text
      .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
      .replace(/<(script|style|noscript|template|iframe|svg|head|title)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
      .replace(/\s+/g, ' ')
      .replace(tag('li'), '\n- ').replace(tag('br'), '\n')
      .replace(tag('\\/?(?:p|h[1-6]|ul|ol|table|section|article|blockquote|hr)'), '\n\n')
      .replace(tag('\\/?(?:div|tr|dt|dd|header|footer)'), '\n')
      .replace(/<\/t[dh]\s*>/gi, ' ')
      // Then every other tag, and whatever has broken quotes.
      .replace(/<(?:\/?[a-z]|!)(?:"[^"]*"|'[^']*'|[^<>"'])*>/gi, '').replace(/<(?:\/?[a-z]|!)[^<>]*>/gi, '')
      // A tag that was never closed: drop the tag and keep the words after it.
      .replace(/<\/?[a-z][a-z\d]*(?:\s+[\w-]+="[^"<>]*")+/gi, '').replace(/<a\s[\s-]*/gi, ' ');
  }
  text = decode(text.replace(/&amp;(?=#?[A-Za-z\d]{1,10};)/g, '&'));
  return text
    .replace(/[\u200b-\u200f\u2060\ufeff\u00ad]/g, '').replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ')
    .split('\n').map((line) => line.trim()).join('\n')
    .replace(/^-\n+(?=[^\n-])/gm, '- ').replace(/^-$/gm, '')
    .replace(/\n{3,}/g, '\n\n').replace(/^(- .*)\n\n(?=- )/gm, '$1\n').trim();
}
