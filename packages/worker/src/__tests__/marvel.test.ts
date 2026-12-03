import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  assertWholeList,
  parseSeriesList,
  parseYears,
} from '../sources/adapters/marvel-comics-app.js';
import { PageChangedError } from '../sources/types.js';

// A real page: the Marvel Comics app's /series list as rendered on 2026-12-03, trimmed.
const html = readFileSync(join(import.meta.dirname, 'fixtures', 'marvel-app-series.html'), 'utf8');

describe('Marvel Comics app series list', () => {
  it('reads each card: ID, title with years, issue count, subscription terms', () => {
    const entries = parseSeriesList(html);
    expect(entries[0]).toEqual({
      nativeId: '5039',
      url: 'https://www.marvelcomicsapp.com/series/5039',
      title: 'Alien: King Killer (2026)',
      startYear: 2026,
      publisher: 'Marvel',
      terms: ['subscription'],
      issuesAvailable: 5,
    });
  });

  it('skips retailer bundles and decodes entities', () => {
    const titles = parseSeriesList(html).map(e => e.title);
    expect(titles.some(t => /bundles/i.test(t ?? ''))).toBe(false);
    expect(titles.every(t => !t?.includes('&amp;'))).toBe(true);
  });

  it('fails loudly when cards lose their titles', () => {
    expect(() => parseSeriesList(html.replace(/_title"/g, '_heading"'))).toThrow(PageChangedError);
  });

  it('fails a list that stopped loading before the oldest series', () => {
    const series = (startYear: number) => ({ nativeId: String(startYear), url: 'u', startYear });
    const years = Array.from({ length: 300 }, (_, i) => 2026 - Math.floor(i / 4));
    expect(() => assertWholeList([...years, 1939].map(series))).not.toThrow();
    expect(() => assertWholeList(years.map(series))).toThrow(/stops at 1952/);
    expect(() => assertWholeList([series(1939)])).toThrow(/Only 1 series/);
  });

  it.each([
    ['2026 - Present', { startYear: 2026 }],
    ['1999 - 2013', { startYear: 1999, endYear: 2013 }],
    ['2024', { startYear: 2024 }],
    ['soon', {}],
  ])('reads years from %s', (text, expected) => {
    expect(parseYears(text)).toEqual(expected);
  });
});
