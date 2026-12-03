const codePoint = (match: string, value: number) =>
  value <= 0x10ffff ? String.fromCodePoint(value) : match;

/** Decodes the HTML entities sites leave in names: numeric ones, the five XML ones, and `&nbsp;`. */
export const decodeEntities = (text: string) =>
  text
    .replace(/&#x([0-9a-f]+);/gi, (match, hex) => codePoint(match, parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (match, dec) => codePoint(match, Number(dec)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
