import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { toTitleKey } from '@justreadcomics/common/dist/catalog.js';
import { describe, expect, it } from 'vitest';

import { ItemTimeoutError } from '../browser.js';
import { parseStoreTitle, itemsForVolume } from '../sources/adapters/books.js';
import {
  nativeIdFromUrl,
  seriesFromPage,
  titleFromSlug,
} from '../sources/adapters/dc-universe-infinite.js';
import { failureTypeOf, signatureOf } from '../sources/classify.js';
import { buildIndex, isNewVolume, matchEntry } from '../sources/match.js';
import { parseRobots } from '../sources/robots.js';
import { BlockedError, PageChangedError, type VolumeRef } from '../sources/types.js';

describe('robots.txt', () => {
  const text = `User-agent: *\nDisallow: /search\nAllow: /search/help\nCrawl-delay: 5\n\nUser-agent: JustReadComicsBot\nDisallow: /private`;

  it('uses our own group when there is one, longest rule winning', () => {
    const rules = parseRobots(
      text,
      'JustReadComicsBot/1.0 (+https://www.justreadcomics.com/about)'
    );
    expect(rules.allows('/private/x')).toBe(false);
    expect(rules.allows('/search')).toBe(true);
  });

  it('falls back to the * group, with its crawl delay', () => {
    const rules = parseRobots(text, 'OtherBot');
    expect(rules.allows('/search?q=x')).toBe(false);
    expect(rules.allows('/search/help')).toBe(true);
    expect(rules.crawlDelayMs).toBe(5000);
  });

  it('understands * and $ wildcards', () => {
    const rules = parseRobots(
      'User-agent: *\nDisallow: /*?page=\nDisallow: /*.pdf$',
      'JustReadComicsBot/1.0'
    );
    expect(rules.allows('/series?page=2')).toBe(false);
    expect(rules.allows('/series')).toBe(true);
    expect(rules.allows('/a/b.pdf')).toBe(false);
    expect(rules.allows('/a/b.pdf?x=1')).toBe(true);
  });

  it("doesn't let a group named after part of our name claim us", () => {
    expect(parseRobots('User-agent: bot\nDisallow: /', 'JustReadComicsBot/1.0').allows('/x')).toBe(
      true
    );
  });

  it('allows everything with no file', () => {
    expect(parseRobots('', 'x').allows('/anything')).toBe(true);
  });
});

describe('failure classification', () => {
  it('sorts errors into the log types', () => {
    expect(failureTypeOf(new BlockedError('403'))).toBe('blocked');
    expect(failureTypeOf(new PageChangedError('no list'))).toBe('page_changed');
    expect(failureTypeOf(new ItemTimeoutError(60000))).toBe('timeout');
    expect(failureTypeOf(Object.assign(new Error('x'), { name: 'TimeoutError' }))).toBe('timeout');
    expect(failureTypeOf(new Error('Protocol error (Runtime.callFunctionOn): Target closed'))).toBe(
      'browser_crash'
    );
    // What a renderer killed for memory looks like from Node (seen in a 1 GB container).
    expect(
      failureTypeOf(
        new Error(
          "Runtime.callFunctionOn timed out. Increase the 'protocolTimeout' setting in launch/connect calls for a higher timeout if needed."
        )
      )
    ).toBe('browser_crash');
    expect(failureTypeOf(new Error('Waiting for selector `.issues` failed'))).toBe(
      'missing_element'
    );
  });

  it('groups the same failure on different pages under one signature', () => {
    const a = signatureOf(
      'dc-universe-infinite',
      'fetch',
      'http_error',
      'HTTP 500 from https://x.example/series/aaaaaaaa-0000-4000-8000-000000000001'
    );
    const b = signatureOf(
      'dc-universe-infinite',
      'fetch',
      'http_error',
      'HTTP 502 from https://x.example/series/bbbbbbbb-0000-4000-8000-000000000002'
    );
    expect(a).toBe(b);
    expect(signatureOf('apple-books', 'fetch', 'http_error', 'HTTP 500')).not.toBe(a);
  });
});

describe('matching', () => {
  const vol = (
    id: string,
    titleKey: string,
    startYear?: number,
    current?: VolumeRef['current']
  ): VolumeRef => ({ id, title: titleKey, titleKey, startYear, current });
  const index = buildIndex(
    [
      vol('b2011', 'batman', 2011, {
        url: 'https://dc.example/comics/series/batman/aaaaaaaa-0000-4000-8000-000000000001',
      } as VolumeRef['current']),
      vol('b2016', 'batman', 2016),
      vol('b2016dup', 'batman', 2016),
      vol('saga', 'saga'),
    ],
    nativeIdFromUrl
  );

  it('trusts the service ID first', () => {
    expect(
      matchEntry(
        { nativeId: 'aaaaaaaa-0000-4000-8000-000000000001', url: 'u', title: 'whatever' },
        index
      )
    ).toMatchObject({ confident: true, reason: 'native-id' });
  });

  it('is confident only with one title-and-year match', () => {
    expect(matchEntry({ nativeId: 'n1', url: 'u', title: 'Batman (2011)' }, index)).toMatchObject({
      confident: true,
      reason: 'title-year',
    });
    expect(matchEntry({ nativeId: 'n2', url: 'u', title: 'Batman (2016)' }, index)).toMatchObject({
      confident: false,
      reason: 'ambiguous',
    });
    expect(matchEntry({ nativeId: 'n3', url: 'u', title: 'Batman (1989)' }, index)).toMatchObject({
      confident: false,
      reason: 'year-mismatch',
    });
    expect(matchEntry({ nativeId: 'n4', url: 'u', title: 'Saga' }, index)).toMatchObject({
      confident: true,
      reason: 'only-volume',
    });
    expect(matchEntry({ nativeId: 'n5', url: 'u', title: 'Nope' }, index)).toMatchObject({
      confident: false,
      reason: 'no-title-match',
    });
  });

  it("never matches a title from another publisher (VIZ's Black Cat isn't Marvel's)", () => {
    const marvel = buildIndex([{ ...vol('cat', 'blackcat'), publisher: 'Marvel' }]);
    const listing = { nativeId: 'n7', url: 'u', title: 'Black Cat' };
    expect(matchEntry({ ...listing, publisher: 'VIZ Media' }, marvel)).toMatchObject({
      confident: false,
      reason: 'no-title-match',
    });
    expect(matchEntry({ ...listing, publisher: 'Marvel' }, marvel)).toMatchObject({
      confident: true,
    });
  });

  it("marks a dated listing for a title's only, undated volume from the same publisher", () => {
    const fromDc = { ...vol('bullets', '100bullets'), publisher: 'DC' };
    const undated = buildIndex([fromDc]);
    const listing = { nativeId: 'n6', url: 'u', title: '100 Bullets (1999-)' };
    expect(matchEntry({ ...listing, publisher: 'DC' }, undated)).toMatchObject({
      confident: false,
      reason: 'undated-volume',
      volume: { id: 'bullets' },
    });
    expect(matchEntry({ ...listing, publisher: 'Marvel' }, undated)).toMatchObject({
      reason: 'no-title-match',
    });
  });

  it('calls a listing new only when no similar title starts within a year of it', () => {
    const near = buildIndex([
      { id: 'a', title: 'ANT-MAN: LAST DAYS 1', titleKey: 'antmanlastdays1', startYear: 2015 },
      { id: 'b', title: 'Batman', titleKey: 'batman', startYear: 2016 },
      { id: 'c', title: 'Spider-Man', titleKey: 'spiderman', startYear: 2025 },
    ]);
    const isNew = (title: string) => isNewVolume({ nativeId: 'x', url: 'u', title }, near);
    expect(isNew('Batman (2026)')).toBe(true);
    expect(isNew('Robin (2015)')).toBe(true);
    expect(isNew('Spider-Man 2099 (2026)')).toBe(true);
    expect(isNew('Batman (2017)')).toBe(false);
    expect(isNew('Batman')).toBe(false);
    expect(isNew('Ant-Man: Last Days (2015)')).toBe(false);
    expect(isNew('The Batman Digital Comic (2016)')).toBe(false);
    expect(isNew('Batman (Digital Comic) (2016)')).toBe(false);
  });
});

describe('store titles', () => {
  it.each([
    ['Batman (2011-2016) #12', { title: 'Batman', startYear: 2011, endYear: 2016, issue: 12 }],
    ['Saga Vol. 1: Chapter One', { title: 'Saga', issue: undefined }],
    ['Saga #54', { title: 'Saga', issue: 54 }],
  ])('parses %s', (name, expected) => {
    expect(parseStoreTitle(name)).toMatchObject(expected);
  });

  it('matches items to a volume and knows when the year confirms it', () => {
    const batman2011 = { id: '1', title: 'Batman', titleKey: 'batman', startYear: 2011 };
    const items = ['Batman (2011-2016) #1', 'Batman (2016-) #1', 'Batman Beyond #1'];
    expect(itemsForVolume(items, n => n, batman2011)).toEqual({
      matched: ['Batman (2011-2016) #1'],
      confident: true,
    });
  });

  it('prefers items dated with our year over undated collections', () => {
    const squad = { id: '1', title: 'Suicide Squad', titleKey: 'suicidesquad', startYear: 1987 };
    const items = [
      'Suicide Squad (1987-2010) #10',
      'Suicide Squad Vol. 1',
      'Suicide Squad (2016-) #1',
    ];
    expect(itemsForVolume(items, n => n, squad)).toEqual({
      matched: ['Suicide Squad (1987-2010) #10'],
      confident: true,
    });
  });

  it("isn't sure from undated collections alone when our volume has a year", () => {
    const gambit = { id: '1', title: 'Gambit', titleKey: 'gambit', startYear: 2004 };
    expect(itemsForVolume(['Gambit', 'Gambit Vol. 1'], n => n, gambit)).toEqual({
      matched: ['Gambit', 'Gambit Vol. 1'],
      confident: false,
    });
  });

  it('without a year of ours, is sure only when the store names at most one series year', () => {
    const fairest = { id: '1', title: 'Fairest', titleKey: 'fairest' };
    expect(
      itemsForVolume(['Fairest (2012-2015) #9', 'Fairest Vol. 1'], n => n, fairest)
    ).toMatchObject({ confident: true });
    const birds = { id: '2', title: 'Birds of Prey', titleKey: 'birdsofprey' };
    expect(
      itemsForVolume(['Birds of Prey (1999-2009) #1', 'Birds of Prey (2016-) #1'], n => n, birds)
    ).toMatchObject({ confident: false });
  });

  it('ignores subtitled items when the full title matches', () => {
    const superman78 = { id: '1', title: "Superman '78", titleKey: toTitleKey("Superman '78") };
    const items = ["Superman '78 (2021-2022) #1", "Superman '78: The Metal Curtain (2023) #1"];
    expect(itemsForVolume(items, n => n, superman78)).toEqual({
      matched: ["Superman '78 (2021-2022) #1"],
      confident: true,
    });
  });

  it('never confidently matches a title only after dropping its subtitle', () => {
    const batman = { id: '1', title: 'Batman', titleKey: 'batman' };
    expect(itemsForVolume(['Batman: Year One #1'], n => n, batman)).toEqual({
      matched: ['Batman: Year One #1'],
      confident: false,
    });
    const yearOne = { id: '2', title: 'Batman: Year One', titleKey: 'batmanyearone' };
    expect(itemsForVolume(['Batman: Year One #1'], n => n, yearOne)).toMatchObject({
      confident: true,
    });
  });

  it('reads DC slugs as titles with years', () => {
    expect(titleFromSlug('aquaman-2011-2016')).toBe('aquaman (2011 - 2016)');
    expect(titleFromSlug('bat-lash')).toBe('bat lash');
  });

  it('reads a DC series page: its name, or its start date when the name has no years', () => {
    // A real page, trimmed: Absolute Batman (2024-), saved 2026-12-03.
    const page = readFileSync(
      join(import.meta.dirname, 'fixtures', 'dcui-series-page.html'),
      'utf8'
    );
    expect(seriesFromPage(page, 'u')).toEqual({ title: 'Absolute Batman (2024)', startYear: 2024 });
    const fringe = page.replace('"name":"Absolute Batman (2024-)"', '"name":"Fringe"');
    expect(seriesFromPage(fringe.replace('2024-10-09', '2008-09-17'), 'u')).toEqual({
      title: 'Fringe (2008)',
      startYear: 2008,
    });
    // The live pages HTML-escape names inside the JSON.
    const escaped = page.replace(
      '"name":"Absolute Batman (2024-)"',
      '"name":"Harley &amp; Ivy (2025-)"'
    );
    expect(seriesFromPage(escaped, 'u')).toMatchObject({ title: 'Harley & Ivy (2025)' });
    // Other valid JSON-LD shapes: @type as a list, blocks in an @graph; an en dash in the years.
    const graph = page.replace(
      /<script type="application\/ld\+json">(.*?)<\/script>/,
      (_, json: string) =>
        `<script type="application/ld+json">${JSON.stringify({
          '@graph': [
            { ...JSON.parse(json), '@type': ['ComicSeries'], name: 'Aquaman (2011–2016)' },
          ],
        })}</script>`
    );
    expect(seriesFromPage(graph, 'u')).toEqual({ title: 'Aquaman (2011 - 2016)', startYear: 2011 });
    expect(() => seriesFromPage('<html></html>', 'u')).toThrow(PageChangedError);
  });
});
