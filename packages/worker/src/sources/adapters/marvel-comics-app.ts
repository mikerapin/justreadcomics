import type { Page } from 'puppeteer';

import { PageChangedError, type CatalogEntry, type CatalogSource } from '../types.js';

// The Marvel Comics app (WEBTOON's replacement for Marvel Unlimited, launched 2026-11) lists its whole
// catalog at /series, loading more as the page scrolls. Its data API needs headers the app's own
// script adds, so this renders the page in headless Chrome and scrolls, as a reader's browser does.
// robots.txt allows everything. Everything in the app comes with the subscription.

const SERIES_CARD = /<a\b[^>]*href="\/series\/(\d+)"[^>]*>([\s\S]*?)<\/a>/g;
// Bulk retailer bundles share the catalog but aren't series a reader looks for.
const NOT_A_SERIES = /\[bundles? of \d+\]/i;
// The full catalog runs to thousands of series; far fewer means the page didn't load.
const MIN_SERIES = 200;
// The list runs newest to oldest and ends with Marvel Comics (1939).
const OLDEST_YEAR = 1939;
// Thousands of series at about 20 per scroll: allow up to 25 minutes for the one page.
const LISTING_MS = 25 * 60_000;

const decode = (text: string) =>
  text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

/** "2026 - Present" -> { startYear: 2026 }, "1999 - 2013" -> both, "2024" -> start only. */
export const parseYears = (text = ''): { startYear?: number; endYear?: number } => {
  const match = text.trim().match(/^(\d{4})(?:\s*[-–—]\s*(\d{4}|Present))?$/i);
  if (!match) return {};
  const endYear = match[2] && /^\d{4}$/.test(match[2]) ? Number(match[2]) : undefined;
  return { startYear: Number(match[1]), ...(endYear ? { endYear } : {}) };
};

/** The series cards in a rendered /series page. Card fields are classes ending in _title etc. */
export const parseSeriesList = (
  html: string,
  base = 'https://www.marvelcomicsapp.com'
): CatalogEntry[] => {
  const entries: CatalogEntry[] = [];
  let cards = 0;
  for (const [, id, inner] of html.matchAll(SERIES_CARD)) {
    cards += 1;
    const field = (name: string) =>
      inner.match(new RegExp(`class="[^"]*_${name}"[^>]*>([^<]*)<`))?.[1]?.trim();
    const title = field('title');
    if (!title) continue;
    const name = decode(title);
    if (NOT_A_SERIES.test(name)) continue;
    const { startYear, endYear } = parseYears(field('subtitle'));
    const issues = Number(field('subtitleSecondary')?.match(/^(\d+)\s+issues?$/i)?.[1]);
    entries.push({
      nativeId: id,
      url: `${base}/series/${id}`,
      // The year goes in the title so matching can tell volumes apart.
      title: startYear ? `${name} (${startYear}${endYear ? ` - ${endYear}` : ''})` : name,
      ...(startYear ? { startYear } : {}),
      // Marvel publishes everything in the app, Star Wars and Disney titles included.
      publisher: 'Marvel',
      terms: ['subscription'],
      ...(Number.isFinite(issues) && issues > 0 ? { issuesAvailable: issues } : {}),
    });
  }
  if (cards && !entries.length)
    throw new PageChangedError('Series cards found, but none had a title');
  return entries;
};

/**
 * Throws unless the list loaded to the end: a clean listing retires everything it leaves out, so a
 * scroll that stopped partway must fail, not pass as the whole catalog.
 */
export const assertWholeList = (entries: CatalogEntry[]) => {
  if (entries.length < MIN_SERIES)
    throw new PageChangedError(`Only ${entries.length} series listed; expected thousands`);
  // The oldest year anywhere in the list, so a last card without a year doesn't fail a whole list.
  const years = entries.flatMap(e => (e.startYear ? [e.startYear] : []));
  const last = years.length ? Math.min(...years) : undefined;
  if (!last || last > OLDEST_YEAR)
    throw new PageChangedError(
      `The list stops at ${last ?? 'a series with no year'}, not ${OLDEST_YEAR}: it didn't load to the end`
    );
};

/** Scrolls until the list stops growing for several rounds in a row. */
const scrollToEnd = async (page: Page) => {
  await page.waitForSelector('a[href^="/series/"]');
  let last = 0;
  let unchanged = 0;
  while (unchanged < 8) {
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await new Promise(resolve => setTimeout(resolve, 1_500));
    const count = await page.$$eval('a[href^="/series/"]', links => links.length);
    unchanged = count === last ? unchanged + 1 : 0;
    last = count;
  }
};

export const marvelComicsApp = (
  base = process.env.MARVEL_APP_BASE_URL ?? 'https://www.marvelcomicsapp.com'
): CatalogSource => ({
  kind: 'catalog',
  service: 'marvel-comics-app',
  intervalHours: 24 * 7,
  respectRobots: true,
  addsUnmatched: true,
  listingMs: LISTING_MS,
  nativeIdFromUrl: url => url.match(/marvelcomicsapp\.com\/series\/(\d+)/)?.[1],
  async *list(ctx) {
    const page = await ctx.renderPage(`${base}/series`, scrollToEnd, { capMs: LISTING_MS });
    const entries = parseSeriesList(page.body, base);
    assertWholeList(entries);
    yield* entries;
  },
});
