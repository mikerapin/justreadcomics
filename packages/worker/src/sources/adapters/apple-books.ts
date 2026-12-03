import { PageChangedError, type LookupSource } from '../types.js';

import { itemsForVolume, storeEntry } from './books.js';

// Apple Books through Apple's public, keyless Search API (about 20 calls a minute). Comics appear
// as ebooks in the "Comics & Graphic Novels" genre, one item per issue or collection. Checked live
// 2026-12-03: DC and Image name issues with the series year ("Fairest (2012-2015) #9"), but Marvel
// sells mostly undated collections ("Gambit Vol. 1"), so most Marvel volumes come back inconclusive.

interface AppleItem {
  kind?: string;
  trackId?: number;
  trackName?: string;
  trackViewUrl?: string;
  genres?: string[];
  price?: number;
}

const LIMIT = 200;

export const appleBooks = (
  base = process.env.ITUNES_BASE_URL ?? 'https://itunes.apple.com'
): LookupSource => ({
  kind: 'lookup',
  service: 'apple-books',
  intervalHours: 1,
  respectRobots: false, // an API with its own published rate limit, not crawled pages
  perRun: 50, // about 8,200 volumes a week at one run an hour
  minDelayMs: 3_500,
  async lookup(ctx, volume) {
    const query = new URLSearchParams({
      term: volume.title,
      media: 'ebook',
      entity: 'ebook',
      limit: String(LIMIT),
      country: 'US',
    });
    const page = await ctx.fetchPage(`${base}/search?${query}`);
    const data = JSON.parse(page.body) as { results?: AppleItem[] };
    if (!Array.isArray(data.results))
      throw new PageChangedError('Search response has no results array');
    const comics = data.results.filter(
      item =>
        item.trackName &&
        item.trackViewUrl &&
        (item.genres ?? []).some(g => /comic|graphic novel/i.test(g))
    );
    const { matched, confident } = itemsForVolume(comics, item => item.trackName as string, volume);
    if (!matched.length) {
      // A full page of results may have cut off the one we want: no answer, not "not carried".
      return data.results.length >= LIMIT
        ? { outcome: 'inconclusive', reason: `results capped at ${LIMIT}` }
        : { outcome: 'not_found' };
    }
    // The lowest ID among the matched items: stable whatever order Apple returns them in.
    const first = matched.reduce((a, b) =>
      (a.trackId ?? Infinity) <= (b.trackId ?? Infinity) ? a : b
    );
    // Not sure it's this volume (undated collections, several series): no answer rather than a guess.
    if (!confident) return { outcome: 'inconclusive', reason: `unsure match: ${first.trackName}` };
    return {
      outcome: 'found',
      entry: storeEntry(
        {
          nativeId: `apple:${first.trackId}`,
          url: first.trackViewUrl as string,
          title: first.trackName,
          terms: matched.every(item => item.price === 0) ? ['free'] : ['purchase'],
        },
        matched.map(item => item.trackName as string)
      ),
    };
  },
});
