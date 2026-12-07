import { PageChangedError, type LookupSource } from '../types.js';

import { itemsForVolume, storeEntry } from './books.js';

// Google Play Books through the Google Books API v1. Needs GOOGLE_BOOKS_KEY (the worker skips this
// source without one), sent as a header, never in the URL. Built from Google's documented response
// format; checked live only far enough to see keyless requests refused (HTTP 429, 2026-12-03).

interface GoogleItem {
  id?: string;
  volumeInfo?: { title?: string; publisher?: string };
  saleInfo?: { saleability?: string; buyLink?: string };
}

const MAX_RESULTS = 40;

export const googlePlayBooks = (
  base = process.env.GOOGLE_BOOKS_BASE_URL ?? 'https://www.googleapis.com'
): LookupSource => ({
  kind: 'lookup',
  service: 'google-play-books',
  intervalHours: 1,
  respectRobots: false, // an API, not crawled pages
  perRun: 40, // 960 a day, under the Books API default quota of 1,000; about 6,700 a week
  minDelayMs: 1_000,
  async lookup(ctx, volume) {
    const query = new URLSearchParams({
      // Quotes would break the query on a title that contains one.
      q: `intitle:"${volume.title.replace(/"/g, ' ')}"`,
      filter: 'ebooks',
      printType: 'books',
      maxResults: String(MAX_RESULTS),
    });
    const key = process.env.GOOGLE_BOOKS_KEY;
    const page = await ctx.fetchPage(
      `${base}/books/v1/volumes?${query}`,
      key ? { 'X-Goog-Api-Key': key } : {}
    );
    const data = JSON.parse(page.body) as { totalItems?: number; items?: GoogleItem[] };
    if (typeof data.totalItems !== 'number')
      throw new PageChangedError('Volumes response has no totalItems');
    const items = data.items ?? [];
    const forSale = items.filter(
      item =>
        item.volumeInfo?.title &&
        item.saleInfo?.buyLink &&
        (item.saleInfo.saleability === 'FOR_SALE' || item.saleInfo.saleability === 'FREE')
    );
    const name = (item: GoogleItem) => item.volumeInfo?.title as string;
    const { matched, confident } = itemsForVolume(
      forSale,
      name,
      volume,
      item => item.volumeInfo?.publisher
    );
    if (!matched.length) {
      // More results than one page holds may hide the one we want: no answer, not "not carried".
      return data.totalItems > items.length
        ? { outcome: 'inconclusive', reason: `${data.totalItems} results, ${items.length} read` }
        : { outcome: 'not_found' };
    }
    // The lowest ID among the matched items: stable whatever order Google returns them in.
    const first = matched.reduce((a, b) => (String(a.id) <= String(b.id) ? a : b));
    // Not sure it's this volume (undated collections, several series): no answer rather than a guess.
    if (!confident) return { outcome: 'inconclusive', reason: `unsure match: ${name(first)}` };
    return {
      outcome: 'found',
      entry: storeEntry(
        {
          nativeId: `google:${first.id}`,
          url: first.saleInfo?.buyLink as string,
          title: name(first),
          terms: matched.every(item => item.saleInfo?.saleability === 'FREE')
            ? ['free']
            : ['purchase'],
        },
        matched.map(name)
      ),
    };
  },
});
