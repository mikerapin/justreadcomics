import { decodeEntities } from '../html.js';
import { PageChangedError, type CatalogEntry, type CatalogSource } from '../types.js';

// VIZ's two memberships, Shonen Jump and VIZ Manga, each list every series in their chapter vault on
// one plain HTML page (every vault series has free chapters). robots.txt allows these pages and
// disallows VIZ's search, its "more" pages, and series_titles.js. The lists give each series' name
// and slug, but no year. Checked against the live site on 2026-12-03: 287 and 258 series, none in
// both. JRC had no manga then, so the source adds the series it lacks.

const MEMBERSHIPS = ['shonenjump', 'vizmanga'] as const;
// Both lists had over 250 series on 2026-12-03; far fewer means the page changed, not the vault.
const MIN_SERIES = 150;
const LINK =
  /<a href="\/(shonenjump|vizmanga)\/chapters\/([^"/?#]+)"[^>]*\bo_chapters-link\b[^>]*>([\s\S]*?)<\/a>/g;

/** Every series on a membership's list page, by slug. */
export const seriesFromList = (html: string, base = 'https://www.viz.com'): CatalogEntry[] => {
  const series = new Map<string, CatalogEntry>();
  for (const [, membership, slug, inner] of html.matchAll(LINK)) {
    const title = decodeEntities(inner.replace(/<[^>]*>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim();
    if (!title) continue;
    series.set(slug, {
      // The slug, not the membership: a series VIZ moves between memberships keeps its link.
      nativeId: slug,
      url: `${base}/${membership}/chapters/${slug}`,
      title,
      publisher: 'VIZ Media',
      terms: ['subscription'],
    });
  }
  return [...series.values()];
};

export const viz = (base = process.env.VIZ_BASE_URL ?? 'https://www.viz.com'): CatalogSource => ({
  kind: 'catalog',
  service: 'viz',
  intervalHours: 24 * 7,
  respectRobots: true, // its Crawl-delay of 2 s is honored too
  addsUnmatched: true,
  async *list(ctx) {
    for (const membership of MEMBERSHIPS) {
      const page = await ctx.fetchPage(`${base}/manga-books/${membership}/section/free-chapters`);
      const series = seriesFromList(page.body, base);
      if (series.length < MIN_SERIES)
        throw new PageChangedError(
          `The ${membership} list has ${series.length} series, expected at least ${MIN_SERIES}`
        );
      yield* series;
    }
  },
});
