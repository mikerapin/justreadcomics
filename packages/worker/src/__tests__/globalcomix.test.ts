import { existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';

import puppeteer, { type Browser } from 'puppeteer';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { closeBrowser, launch } from '../browser.js';
import {
  catalogComics,
  globalcomix,
  initialCatalogPage,
  termsOf,
  toEntry,
  type CatalogPage,
  type GcComic,
} from '../sources/adapters/globalcomix.js';
import { createContext } from '../sources/fetch.js';
import {
  BlockedError,
  PageChangedError,
  type CatalogEntry,
  type CatalogSource,
} from '../sources/types.js';

const fixture = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8');

// Real pages: Top Cow's catalog page 1 as GlobalComix's API returned it on 2026-12-03, cut to five
// comics and the fields the adapter reads; and Top Cow's publisher page, cut to its title and the
// server-rendered state for that catalog page.
const catalogPage: CatalogPage = JSON.parse(fixture('globalcomix-catalog-page.json'));
const comics = catalogPage.payload?.results as GcComic[];
const bySlug = (slug: string) => comics.find(c => c.slug === slug) as GcComic;

// Counts seen on live series pages, for terms the Top Cow page doesn't show.
const comic = (counts: Partial<GcComic>): GcComic => ({
  id: 1,
  slug: 'x',
  name: 'X',
  lang: 'en',
  total_published_releases: 1,
  free_release_count: 0,
  count_gold: 0,
  count_premium_only: 0,
  count_for_sale: 0,
  ...counts,
});

describe('GlobalComix terms', () => {
  it.each([
    // Watchmen (DC): every release sold one by one, none in Gold.
    [
      'sold only',
      { total_published_releases: 18, count_premium_only: 18, count_for_sale: 18 },
      ['purchase'],
    ],
    // Deadpool/Wolverine (Marvel): half in Gold, all for sale.
    [
      'Gold and sold',
      { total_published_releases: 10, count_gold: 5, count_premium_only: 5, count_for_sale: 10 },
      ['subscription', 'purchase'],
    ],
    // The Jump: an independent comic under the free license, counted nowhere.
    ['free license', { total_published_releases: 7 }, ['free']],
  ])('reads %s', (_, counts, terms) => {
    expect(termsOf(comic(counts))).toEqual(terms);
  });

  it('reads Gold releases made free, and Gold alone', () => {
    expect(termsOf(bySlug('aphrodite-ix-rebrith-toons-'))).toEqual(['free', 'subscription']);
    expect(termsOf(bySlug('cyberforce'))).toEqual(['subscription']);
    expect(termsOf(bySlug('artifacts'))).toEqual(['subscription', 'purchase']);
  });
});

describe('GlobalComix catalog entries', () => {
  it('lists a comic by its ID, with the publisher JRC files it under', () => {
    expect(toEntry(bySlug('artifacts'), 'Image')).toEqual({
      nativeId: '5062',
      url: 'https://globalcomix.com/c/artifacts',
      title: 'Artifacts',
      publisher: 'Image',
      terms: ['subscription', 'purchase'],
      issuesAvailable: 6,
    });
  });

  it('takes the start year from the name only, never from the year it came to GlobalComix', () => {
    // Cyber Force's `year` is 1992, but the name carries none.
    expect(toEntry(bySlug('cyberforce'), 'Image')).not.toHaveProperty('startYear');
    expect(
      toEntry(comic({ name: 'Detective Comics (1937-2011)', year: 2013 } as Partial<GcComic>), 'DC')
    ).toMatchObject({ title: 'Detective Comics (1937-2011)', startYear: 1937 });
  });

  it('skips comics with nothing published and editions in other languages', () => {
    expect(toEntry(comic({ total_published_releases: 0 }), 'DC')).toBeUndefined();
    expect(toEntry(comic({ lang: 'pt' }), 'DC')).toBeUndefined();
  });

  it('reads the first catalog page from the server-rendered state', () => {
    const page = initialCatalogPage(fixture('globalcomix-publisher-page.html'));
    expect(page?.payload?.pagination?.total_results).toBe(76);
    expect((page?.payload?.results as GcComic[]).map(c => c.slug)).toEqual([
      'aphrodite-ix-rebrith-toons-',
      'artifacts',
    ]);
    expect(initialCatalogPage('<html></html>')).toBeUndefined();
  });
});

describe('GlobalComix catalog completeness', () => {
  const page = (results: GcComic[], total: number): CatalogPage => ({
    payload: { results, pagination: { total_results: total } },
  });

  it('merges pages, counting a comic seen twice once', () => {
    const [a, b, c] = comics;
    expect(catalogComics([page([a, b], 3), page([b, c], 3)], 'top-cow')).toHaveLength(3);
  });

  it('fails a catalog that stopped loading before its last comic', () => {
    expect(() => catalogComics([page(comics.slice(0, 2), 76)], 'top-cow')).toThrow(
      /loaded 2 of 76 comics/
    );
    expect(() => catalogComics([], 'top-cow')).toThrow(PageChangedError);
  });

  it('fails loudly when a comic loses its counts', () => {
    const renamed = { ...comics[0], count_gold: undefined } as unknown as GcComic;
    expect(() => catalogComics([page([renamed], 1)], 'top-cow')).toThrow(
      /lacks its ID, name, or counts/
    );
  });
});

// The browser path, against a stand-in for GlobalComix: each publisher page builds an A-Z catalog
// whose sections load from a JSON API only when scrolled into view, as the live pages do.
const hasChrome = existsSync(await puppeteer.executablePath({ headless: 'shell' }));

describe.skipIf(!hasChrome)('GlobalComix listing in a browser', { timeout: 60_000 }, () => {
  const PER_PAGE = 2;
  const artists = { dc: 1, marvel: 2, 'top-cow': 3 } as const;
  let refuse: number | undefined;
  let server: Server;
  let base: string;
  let browser: Browser | undefined;

  const catalogFor = (artist: number) =>
    comics.map((c, i) => ({ ...c, id: artist * 1000 + i, slug: `${c.slug}-${artist}` }));

  const publisherPage = (artist: number) => `<!doctype html><title>Publisher</title>
<style>a, .s { display: block; height: 500px; }</style><main id="list"></main>
<script>
  const pages = ${Math.ceil(comics.length / PER_PAGE)};
  for (let n = 1; n <= pages; n++) {
    const section = document.createElement('section');
    section.innerHTML = '<div class="s" data-testid="catalog-skeleton"></div>';
    document.getElementById('list').append(section);
    new IntersectionObserver(async (seen, observer) => {
      if (!seen.some(s => s.isIntersecting)) return;
      observer.disconnect();
      const res = await fetch('/v1/artists/${artist}/comics?sort=alpha&p=' + n + '&perpage=${PER_PAGE}');
      if (!res.ok) return;
      const { payload } = await res.json();
      section.innerHTML = payload.results
        .map(c => '<a data-testid="catalog-row" href="/c/' + c.slug + '">' + c.name + '</a>')
        .join('');
    }).observe(section);
  }
</script>`;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      const account = url.pathname.match(/^\/a\/([\w-]+)$/)?.[1] as keyof typeof artists;
      const api = url.pathname.match(/^\/v1\/artists\/(\d+)\/comics$/);
      if (url.pathname === '/robots.txt') {
        res.writeHead(200, { 'content-type': 'text/plain' }).end('User-agent: *\nDisallow: /my/\n');
      } else if (account && artists[account]) {
        res.writeHead(200, { 'content-type': 'text/html' }).end(publisherPage(artists[account]));
      } else if (api && refuse && url.searchParams.get('p') === '2') {
        res.writeHead(refuse, { 'content-type': 'application/json' }).end('{}');
      } else if (api) {
        const all = catalogFor(Number(api[1]));
        const p = Number(url.searchParams.get('p'));
        const payload = {
          results: all.slice((p - 1) * PER_PAGE, p * PER_PAGE),
          pagination: { page: p, total_results: all.length },
        };
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ payload }));
      } else {
        res.writeHead(404).end();
      }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  });
  afterAll(async () => {
    if (browser) await closeBrowser(browser);
    server.close();
  });

  const list = async (source: CatalogSource) => {
    const ctx = createContext({
      respectRobots: true,
      minDelayMs: 0,
      getBrowser: async () => (browser ??= await launch()),
    });
    const entries: CatalogEntry[] = [];
    for await (const entry of source.list(ctx)) entries.push(entry);
    return entries;
  };

  it('scrolls every publisher catalog to the end and lists each comic', async () => {
    refuse = undefined;
    const entries = await list(globalcomix(base));
    expect(entries).toHaveLength(3 * comics.length);
    expect(new Set(entries.map(e => e.publisher))).toEqual(new Set(['DC', 'Marvel', 'Image']));
    expect(entries.find(e => e.nativeId === '3001')).toMatchObject({
      url: `${base}/c/artifacts-3`,
      publisher: 'Image',
      terms: ['subscription', 'purchase'],
    });
  });

  it('stops at a refused catalog page instead of passing a partial catalog', async () => {
    refuse = 403;
    await expect(list(globalcomix(base))).rejects.toBeInstanceOf(BlockedError);
    refuse = 500;
    await expect(list(globalcomix(base))).rejects.toThrow(/HTTP 500/);
  });
});
