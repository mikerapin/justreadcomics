import { parseVolumeName, type Terms } from '@justreadcomics/common/dist/catalog.js';
import type { HTTPResponse, Page } from 'puppeteer';

import { decodeEntities } from '../html.js';
import {
  BlockedError,
  HttpStatusError,
  PageChangedError,
  type CatalogEntry,
  type CatalogSource,
} from '../types.js';

// GlobalComix carries about 37,000 comics, nearly all from independent creators. The series JRC
// tracks come from three publisher accounts, each with an A-Z catalog page (/a/<account>) that loads
// 48 comics at a time from GlobalComix's API as the list scrolls into view. The API answers plain
// requests with HTTP 400 (it needs headers the site's own script adds), so this renders each page in
// headless Chrome, scrolls it to the end, and reads the catalog pages the site loaded. Each comic
// carries its name, release count, and how many releases are free, included with Gold (the
// subscription), or for sale. robots.txt allows /a/ and the API's /v1/. Checked against the live site
// on 2026-12-03: DC 2,467 comics, Marvel 380, Top Cow 76.
//
// Series pages (/c/<slug>) and the /c/ sitemap carry the same facts one series at a time; about
// 2,100 of the sitemap's names match a JRC title, far too many pages to fetch in one run.

/**
 * The publisher accounts whose series JRC tracks, and the publisher JRC files each one under. Other
 * publishers on GlobalComix (Dark Horse, IDW, Mad Cave) have no volumes in JRC yet; add an account
 * here when JRC gains one.
 */
export const PUBLISHERS = [
  { account: 'dc', publisher: 'DC' },
  { account: 'marvel', publisher: 'Marvel' },
  // Top Cow publishes through Image.
  { account: 'top-cow', publisher: 'Image' },
] as const;

const CATALOG_API = /\/v1\/artists\/\d+\/comics\?/;
const ROW = '[data-testid="catalog-row"]';
const SKELETON = '[data-testid="catalog-skeleton"]';
// DC's 52 catalog pages take about 4 minutes to scroll through.
const PAGE_CAP_MS = 10 * 60_000;
// At the bottom with sections still unloaded and no new rows for this long, stop scrolling: the
// count check then fails the run instead of passing a partial catalog.
const STALL_MS = 30_000;
// The whole listing took under 5 minutes on 2026-12-03.
const LISTING_MS = 15 * 60_000;

/** One comic as the catalog API returns it; only the fields used here. */
export interface GcComic {
  id: number;
  slug: string;
  name: string;
  lang?: string;
  is_free?: boolean;
  total_published_releases: number;
  free_release_count: number;
  count_gold: number;
  count_premium_only: number;
  count_for_sale: number;
}

/** One page of a publisher's catalog, as the API returns it. */
export interface CatalogPage {
  payload?: {
    results?: unknown[];
    pagination?: { page?: number; total_pages?: number; total_results?: number };
  };
}

const COUNTS = [
  'total_published_releases',
  'free_release_count',
  'count_gold',
  'count_premium_only',
  'count_for_sale',
] as const;

const isComic = (value: unknown): value is GcComic => {
  const comic = value as Partial<GcComic> | null;
  return (
    typeof comic?.id === 'number' &&
    typeof comic.slug === 'string' &&
    typeof comic.name === 'string' &&
    COUNTS.every(field => typeof comic[field] === 'number')
  );
};

/**
 * Terms as the series page shows them, from the catalog's counts. A release included with Gold is
 * in `count_gold`; one only for sale is in `count_premium_only`; one Gold made free is in
 * `free_release_count`. A release in none of them is under the free license (an independent comic,
 * say). `count_for_sale` counts every release a reader can buy.
 */
export const termsOf = (comic: GcComic): Terms[] => {
  const freeLicense =
    comic.total_published_releases -
    comic.count_gold -
    comic.count_premium_only -
    comic.free_release_count;
  const terms: Terms[] = [];
  if (comic.is_free || comic.free_release_count > 0 || freeLicense > 0) terms.push('free');
  if (comic.count_gold > 0) terms.push('subscription');
  if (comic.count_for_sale > 0) terms.push('purchase');
  return terms;
};

/**
 * One catalog comic as a listing; undefined for a comic with nothing published yet or in a language
 * other than English (JRC's volumes are English editions). The comic's `year` field is when it came
 * to GlobalComix, not when the series started, so the year comes only from the name.
 */
export const toEntry = (
  comic: GcComic,
  publisher: string,
  base = 'https://globalcomix.com'
): CatalogEntry | undefined => {
  if (comic.total_published_releases < 1) return undefined;
  if (comic.lang && comic.lang !== 'en') return undefined;
  const title = decodeEntities(comic.name).trim();
  const { startYear } = parseVolumeName(title);
  const terms = termsOf(comic);
  return {
    // GlobalComix's comic ID survives a renamed slug.
    nativeId: String(comic.id),
    url: `${base}/c/${comic.slug}`,
    title,
    ...(startYear ? { startYear } : {}),
    publisher,
    ...(terms.length ? { terms } : {}),
    issuesAvailable: comic.total_published_releases,
  };
};

/** The catalog's first page as the server rendered it into the page, if it's there. */
export const initialCatalogPage = (html: string): CatalogPage | undefined => {
  const json = html.match(/window\.__INITIAL_STATE__\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/)?.[1];
  if (!json) return undefined;
  type Query = { queryKey?: unknown[]; state?: { data?: { data?: CatalogPage } } };
  let state: { queries?: Query[] };
  try {
    state = JSON.parse(json);
  } catch {
    return undefined; // the pages the script loaded still have to add up
  }
  return state.queries?.find(q => q.queryKey?.[0] === 'publisherCatalogPage')?.state?.data?.data;
};

/**
 * Every comic in a publisher's catalog. Throws unless the pages hold exactly as many comics as the
 * catalog says it has: a clean listing retires everything it leaves out.
 */
export const catalogComics = (pages: CatalogPage[], account: string): GcComic[] => {
  const comics = new Map<number, GcComic>();
  const totals = new Set<number>();
  for (const page of pages) {
    const total = page.payload?.pagination?.total_results;
    if (typeof total === 'number') totals.add(total);
    for (const comic of page.payload?.results ?? []) {
      if (!isComic(comic))
        throw new PageChangedError(`A ${account} catalog comic lacks its ID, name, or counts`);
      comics.set(comic.id, comic);
    }
  }
  const [total] = totals;
  if (totals.size !== 1 || !total)
    throw new PageChangedError(`The ${account} catalog pages give no single total`);
  if (comics.size !== total)
    throw new PageChangedError(
      `The ${account} catalog loaded ${comics.size} of ${total} comics: it didn't load to the end`
    );
  return [...comics.values()];
};

/**
 * Scrolls a screen at a time, the way a reader would, until every section of the A-Z catalog has
 * loaded or `stop` says to give up. A section loads as it comes into view; at the bottom, any
 * skipped section is brought back into view.
 */
const scrollCatalog = async (page: Page, stop: () => boolean) => {
  await page.waitForSelector(ROW);
  let rows = 0;
  let grewAt = Date.now();
  while (!stop()) {
    const state = await page.evaluate(
      (row, skeleton) => {
        const pending = document.querySelector(skeleton);
        const atEnd = window.scrollY + window.innerHeight >= document.body.scrollHeight - 2;
        if (atEnd && pending) pending.scrollIntoView();
        else window.scrollBy(0, window.innerHeight);
        return { atEnd, pending: !!pending, rows: document.querySelectorAll(row).length };
      },
      ROW,
      SKELETON
    );
    if (state.atEnd && !state.pending) break;
    if (state.rows !== rows) {
      rows = state.rows;
      grewAt = Date.now();
    } else if (state.atEnd && Date.now() - grewAt > STALL_MS) break;
    await new Promise(resolve => setTimeout(resolve, 400));
  }
};

/** The catalog API pages a rendered publisher page loads while it scrolls to the end. */
const loadCatalog = async (page: Page, url: string) => {
  const pages: CatalogPage[] = [];
  const reads: Promise<unknown>[] = [];
  let refused: HTTPResponse | undefined;
  page.on('response', res => {
    if (res.request().method() !== 'GET' || !CATALOG_API.test(res.url())) return;
    if (res.status() >= 400) refused ??= res;
    // A page that doesn't parse is missing from the count, which fails the listing.
    else
      reads.push(
        res.json().then(
          json => pages.push(json),
          () => undefined
        )
      );
  });
  // Reload with the listener attached, so the pages the script loads at once aren't missed.
  const reloaded = (await page.reload({ waitUntil: 'domcontentloaded' }))?.status() ?? 0;
  if ([401, 403, 429].includes(reloaded)) throw new BlockedError(`HTTP ${reloaded} from ${url}`);
  await scrollCatalog(page, () => !!refused);
  await Promise.all(reads);
  if (refused) {
    const status = refused.status();
    if ([401, 403, 429].includes(status))
      throw new BlockedError(`HTTP ${status} from ${refused.url()}`);
    throw new HttpStatusError(status, refused.url());
  }
  return pages;
};

export const globalcomix = (
  base = process.env.GLOBALCOMIX_BASE_URL ?? 'https://globalcomix.com'
): CatalogSource => ({
  kind: 'catalog',
  service: 'globalcomix',
  intervalHours: 24 * 7,
  respectRobots: true,
  // Most of GlobalComix is outside JRC's catalog: confirm the series JRC has, never add the rest.
  knownTitlesOnly: true,
  listingMs: LISTING_MS,
  async *list(ctx) {
    for (const { account, publisher } of PUBLISHERS) {
      const url = `${base}/a/${account}`;
      let pages: CatalogPage[] = [];
      const page = await ctx.renderPage(
        url,
        async p => {
          pages = await loadCatalog(p, url);
        },
        { capMs: PAGE_CAP_MS }
      );
      const first = initialCatalogPage(page.body);
      const comics = catalogComics(first ? [first, ...pages] : pages, account);
      for (const comic of comics) {
        const entry = toEntry(comic, publisher, base);
        if (entry) yield entry;
      }
    }
  },
});
