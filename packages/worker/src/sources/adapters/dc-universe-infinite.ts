import { parseVolumeName } from '@justreadcomics/common/dist/catalog.js';

import { decodeEntities } from '../html.js';
import {
  HttpStatusError,
  PageChangedError,
  type CatalogEntry,
  type CatalogSource,
} from '../types.js';

// DC Universe Infinite lists every comic series in its sitemap: one URL per series,
// /comics/series/<slug>/<uuid>. The UUID is the series' stable ID; the 2023 links carry it too.
// Each series page is server-rendered with a schema.org ComicSeries (name, start date), read for
// series not yet linked by UUID. Checked against the live site on 2026-12-03: 2,058 series; a
// sample of 92 series pages all loaded, and one listed series returned 404 to readers too.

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

/** The name and start year from a series page's schema.org ComicSeries. */
export const seriesFromPage = (
  html: string,
  url: string
): Pick<CatalogEntry, 'title' | 'startYear'> => {
  for (const [, json] of html.matchAll(
    /<script[^>]+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g
  )) {
    type Node = {
      '@type'?: string | string[];
      '@graph'?: Node[];
      name?: string;
      startDate?: string;
    };
    let parsed: Node | Node[];
    try {
      parsed = JSON.parse(json);
    } catch {
      continue; // another block may still hold the series
    }
    // JSON-LD may be one object, an array, or an @graph; @type a string or a list.
    const nodes = [parsed].flat().flatMap(node => node['@graph'] ?? [node]);
    const data = nodes.find(node => [node['@type']].flat().includes('ComicSeries') && node.name);
    if (!data?.name) continue;
    // "Aquaman (2011-2016)"; "Fringe" has only its start date.
    const { title, startYear: named, endYear } = parseVolumeName(decodeEntities(data.name));
    const startYear = named ?? (Number(data.startDate?.slice(0, 4)) || undefined);
    const years = startYear ? ` (${startYear}${endYear ? ` - ${endYear}` : ''})` : '';
    return { title: `${title}${years}`, ...(startYear ? { startYear } : {}) };
  }
  throw new PageChangedError(`No series data on ${url}`);
};

export const dcUniverseInfinite = (
  base = process.env.DCUI_BASE_URL ?? 'https://www.dcuniverseinfinite.com'
): CatalogSource => ({
  kind: 'catalog',
  service: 'dc-universe-infinite',
  intervalHours: 24 * 7,
  respectRobots: true,
  addsUnmatched: true,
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
  async describe(entry, ctx) {
    // The sitemap names a few series whose pages are gone for readers too: a 404 or 410, or a
    // redirect away from the series.
    let page;
    try {
      page = await ctx.fetchPage(entry.url);
    } catch (err) {
      if (err instanceof HttpStatusError && (err.status === 404 || err.status === 410))
        return undefined;
      throw err;
    }
    if (!SERIES.test(page.url)) return undefined;
    return { ...entry, ...seriesFromPage(page.body, entry.url) };
  },
});
