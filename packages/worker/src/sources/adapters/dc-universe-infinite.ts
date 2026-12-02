import { PageChangedError, type CatalogEntry, type CatalogSource } from '../types.js';

// DC Universe Infinite lists every comic series in its sitemap: one URL per series,
// /comics/series/<slug>/<uuid>. The UUID is the series' stable ID; the 2023 links carry it too.
// Built from the standard sitemap format and the 1,957 stored URLs; not yet run against the live site.

const UUID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
const SERIES = /\/comics\/series\/([^/?#]+)\/([0-9a-f-]{36})/i;

export const sitemapLocs = (xml: string) =>
  [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map(m => m[1].replace(/&amp;/g, '&'));

/** "aquaman-2011-2016" -> "aquaman (2011 - 2016)", "anarky-1999" -> "anarky (1999)". */
export const titleFromSlug = (slug: string) => {
  const years = slug.match(/^(.*?)-(\d{4})(?:-(\d{4}))?$/);
  if (!years) return slug.replace(/-/g, ' ');
  const [, name, start, end] = years;
  return `${name.replace(/-/g, ' ')} (${start}${end ? ` - ${end}` : ''})`;
};

export const nativeIdFromUrl = (url: string) => url.match(UUID)?.[1].toLowerCase();

/**
 * The series in one comic-series sitemap. Throws if the file has no series URLs, or if any of its
 * URLs no longer look like series URLs: a partial listing must fail, because a clean listing
 * retires everything it leaves out.
 */
export const seriesInSitemap = (xml: string, url: string): CatalogEntry[] => {
  const locs = sitemapLocs(xml);
  const entries: CatalogEntry[] = [];
  for (const loc of locs) {
    const match = loc.match(SERIES);
    if (!match) throw new PageChangedError(`Unrecognized URL in ${url}: ${loc}`);
    entries.push({
      nativeId: match[2].toLowerCase(),
      url: loc,
      title: titleFromSlug(match[1]),
      publisher: 'DC',
    });
  }
  if (!entries.length) throw new PageChangedError(`No series URLs in ${url}`);
  return entries;
};

export const dcUniverseInfinite = (
  base = process.env.DCUI_BASE_URL ?? 'https://www.dcuniverseinfinite.com'
): CatalogSource => ({
  kind: 'catalog',
  service: 'dc-universe-infinite',
  intervalHours: 24 * 7,
  respectRobots: true,
  nativeIdFromUrl,
  async *list(ctx) {
    const index = await ctx.fetchPage(`${base}/sitemap.xml`);
    const sitemaps = sitemapLocs(index.body).filter(url =>
      /sitemap-comicseries-\d+\.xml(\.gz)?$/i.test(url)
    );
    if (!sitemaps.length)
      throw new PageChangedError('The sitemap index lists no comic series sitemaps');
    // Fail loudly rather than skip part of the catalog.
    if (sitemaps.some(url => url.endsWith('.gz')))
      throw new PageChangedError('Comic series sitemaps are now gzipped');
    for (const url of sitemaps) {
      const page = await ctx.fetchPage(url);
      yield* seriesInSitemap(page.body, url);
    }
  },
});
