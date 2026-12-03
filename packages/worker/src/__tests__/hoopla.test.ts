import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { toTitleKey } from '@justreadcomics/common/dist/catalog.js';
import { describe, expect, it } from 'vitest';

import { hoopla, parseIssues, resultFor, type Hit } from '../sources/adapters/hoopla.js';
import {
  HttpStatusError,
  PageChangedError,
  type SourceContext,
  type VolumeRef,
} from '../sources/types.js';

// Real responses from Hoopla's GraphQL gateway for the adapter's own query, saved 2026-12-03:
// the comics searches for "Saga", "Hawkeye", and "BATMAN ADVENTURES", each every result.
const fixture = (name: string) =>
  readFileSync(join(import.meta.dirname, 'fixtures', `hoopla-search-${name}.json`), 'utf8');
const search = (name: string) =>
  (JSON.parse(fixture(name)) as { data: { search: { found: number; hits: Hit[] } } }).data.search;

const volume = (title: string, startYear?: number, publisher = 'Marvel'): VolumeRef => ({
  id: 'v1',
  title,
  titleKey: toTitleKey(title),
  ...(startYear ? { startYear } : {}),
  publisher,
});

const answer = (name: string, ref: VolumeRef) => {
  const { hits, found } = search(name);
  return resultFor(hits, found, ref);
};

describe('Hoopla issue ranges', () => {
  it.each([
    ['1-6', [1, 2, 3, 4, 5, 6]],
    [' 14, 16, 18, 20', [14, 16, 18, 20]],
    [' 11, 28, & 56-57', [11, 28, 56, 57]],
    ['0-2 & 5', [0, 1, 2, 5]],
  ])('reads %j', (text, issues) => {
    expect(parseIssues(text)).toEqual(issues);
  });

  it.each([null, '', 'Annual 1', '7-3', '1-5000'])('gives up on %j', text => {
    expect(parseIssues(text)).toBeUndefined();
  });
});

describe('Hoopla matching', () => {
  it('finds an undated series whose first title came out in the start year, with its issues', () => {
    expect(answer('saga', volume('Saga', 2012, 'Image'))).toEqual({
      outcome: 'found',
      entry: {
        nativeId: '1428524766',
        url: 'https://www.hoopladigital.com/comic/publisher/1428524764/series/saga/1428524766',
        title: 'Saga',
        publisher: 'Image Comics',
        terms: ['library'],
        issuesAvailable: 72,
      },
    });
  });

  it('finds a series named with the start year', () => {
    const result = answer('hawkeye', volume('Hawkeye', 2012));
    expect(result).toMatchObject({
      outcome: 'found',
      entry: { nativeId: '2847283424', title: 'Hawkeye (2012-2015)', startYear: 2012 },
    });
    // Two of its titles have no issue range, so its issues can't be counted.
    expect(result.outcome === 'found' && result.entry.issuesAvailable).toBeUndefined();
    expect(answer('hawkeye', volume('Hawkeye', 1983))).toMatchObject({
      entry: { title: 'Hawkeye (1983)' },
    });
  });

  it('settles two series of one start year by the end year', () => {
    // Hoopla has both "Silk (2015)" and "Silk (2015-2017)", as JRC does.
    const hit = (id: string, name: string): Hit => ({
      titleId: id,
      title: 'Silk',
      issueNumberDescription: '1',
      releaseDate: '2021-07-21T00:00:00.000Z',
      publisher: { id: '2847268902', name: 'Marvel Entertainment' },
      series: { id, name },
    });
    const hits = [hit('1', 'Silk (2015)'), hit('2', 'Silk (2015-2017)')];
    const silk = (endYear?: number) => ({
      ...volume('Silk', 2015),
      ...(endYear ? { endYear } : {}),
    });
    expect(resultFor(hits, 2, silk())).toMatchObject({ entry: { nativeId: '1' } });
    expect(resultFor(hits, 2, silk(2017))).toMatchObject({ entry: { nativeId: '2' } });
    expect(resultFor(hits, 2, silk(2016))).toEqual({
      outcome: 'inconclusive',
      reason: expect.stringMatching(/^several series: Silk \(2015\)/),
    });
  });

  it('matches across a leading "The" only with a start year', () => {
    expect(answer('batman-adventures', volume('The Batman Adventures', 1992, 'DC'))).toMatchObject({
      outcome: 'found',
      entry: { title: 'Batman Adventures (1992-1995)' },
    });
    expect(answer('batman-adventures', volume('The Batman Adventures', undefined, 'DC'))).toEqual({
      outcome: 'inconclusive',
      reason: expect.stringMatching(/^unsure match: Batman Adventures \(1992-1995\)/),
    });
  });

  it("won't pair an undated volume with a dated series", () => {
    expect(answer('batman-adventures', volume('BATMAN ADVENTURES', undefined, 'DC'))).toEqual({
      outcome: 'inconclusive',
      reason: expect.stringMatching(/^unsure match: Batman Adventures \(1992-1995\)/),
    });
  });

  it('is unsure of another publisher or an undated series from another year', () => {
    expect(answer('hawkeye', volume('Hawkeye', 2012, 'DC'))).toMatchObject({
      outcome: 'inconclusive',
    });
    expect(answer('saga', volume('Saga', 2013, 'Image'))).toEqual({
      outcome: 'inconclusive',
      reason: 'unsure match: Saga [Image Comics, first released 2012]',
    });
  });

  it('needs every result for an undated series', () => {
    const { hits } = search('saga');
    expect(resultFor(hits.slice(0, 40), 80, volume('Saga', 2012, 'Image'))).toMatchObject({
      outcome: 'inconclusive',
    });
  });

  it('is not found only when every result was read', () => {
    const { hits } = search('saga');
    expect(answer('saga', volume('Copperhead', 2014, 'Image'))).toEqual({
      outcome: 'not_found',
    });
    expect(resultFor(hits, 120, volume('Copperhead', 2014, 'Image'))).toEqual({
      outcome: 'inconclusive',
      reason: 'read 80 of 120 results',
    });
  });

  it('treats another year of the same series as another volume', () => {
    // Hoopla has Hawkeye (1983), (1994), (2012-2015), (2016-2018), and an undated Hawkeye.
    expect(answer('hawkeye', volume('Hawkeye', 2003))).toMatchObject({
      outcome: 'inconclusive',
      reason: expect.stringMatching(/^unsure match: Hawkeye \[/),
    });
  });
});

describe('Hoopla lookup', () => {
  const ctxFor = (respond: (url: URL) => string) => {
    const requests: { url: URL; headers?: Record<string, string> }[] = [];
    const ctx: SourceContext = {
      async fetchPage(url, headers) {
        requests.push({ url: new URL(url), headers });
        return { url, status: 200, body: respond(new URL(url)), contentType: 'application/json' };
      },
      renderPage: () => Promise.reject(new Error('no browser')),
    };
    return { ctx, requests };
  };
  const variables = (url: URL) => JSON.parse(url.searchParams.get('variables') ?? '{}');

  it('sends the comics search as one GET with the header the gateway asks for', async () => {
    const { ctx, requests } = ctxFor(() => fixture('saga'));
    const result = await hoopla('https://gw.test').lookup(ctx, volume('Saga', 2012, 'Image'));
    expect(result.outcome).toBe('found');
    expect(requests).toHaveLength(1);
    expect(requests[0].url.origin + requests[0].url.pathname).toBe('https://gw.test/graphql');
    expect(requests[0].headers).toEqual({ 'apollo-require-preflight': 'true' });
    expect(variables(requests[0].url)).toEqual({
      c: { q: 'Saga', kindId: '10', pagination: { page: 1, pageSize: 100 } },
    });
  });

  it('reads on to the end of a list it can finish, and stops at three pages', async () => {
    const page = (found: number) => (url: URL) => {
      const n = variables(url).c.pagination.page;
      const hits = Array.from({ length: 100 }, (_, i) => ({
        titleId: `${n}-${i}`,
        title: 'Other',
      }));
      return JSON.stringify({ data: { search: { found, hits } } });
    };
    const short = ctxFor(page(250));
    expect(await hoopla().lookup(short.ctx, volume('Saga', 2012))).toEqual({
      outcome: 'not_found',
    });
    expect(short.requests).toHaveLength(3);
    const long = ctxFor(page(900));
    expect(await hoopla().lookup(long.ctx, volume('Saga', 2012))).toEqual({
      outcome: 'inconclusive',
      reason: 'read 300 of 900 results',
    });
    expect(long.requests).toHaveLength(3);
  });

  it('fails as a changed page when the gateway rejects the query or answers oddly', async () => {
    const lookup = (ctx: SourceContext) => hoopla().lookup(ctx, volume('Saga', 2012));
    await expect(
      lookup(ctxFor(() => JSON.stringify({ errors: [{ message: 'Cannot query field' }] })).ctx)
    ).rejects.toThrow(PageChangedError);
    await expect(lookup(ctxFor(() => '<html>').ctx)).rejects.toThrow(PageChangedError);
    const rejected: SourceContext = {
      fetchPage: url => Promise.reject(new HttpStatusError(400, url, '{"errors":[]}')),
      renderPage: () => Promise.reject(new Error('no browser')),
    };
    await expect(lookup(rejected)).rejects.toThrow(PageChangedError);
  });
});
