import { parseVolumeName, toSlug, toTitleKey } from '@justreadcomics/common/dist/catalog.js';

import {
  HttpStatusError,
  PageChangedError,
  type CatalogEntry,
  type LookupResult,
  type LookupSource,
  type SourceContext,
  type VolumeRef,
} from '../types.js';

import { parseStoreTitle } from './books.js';

// Hoopla, a library service. Its comics search (/search?q=<title>&kindId=10, which robots.txt
// allows) is built in the browser from one call to Hoopla's GraphQL gateway; this adapter makes that
// call itself, as a GET with the worker's User-Agent and no login. The gateway has no robots.txt.
// Each result names its series ("Batman (2016-)", "Saga"), publisher, issue range, and release
// date, so one request per 100 results answers a volume. Checked against the live site on 2026-12-03.

const QUERY =
  'query($c:SearchCriteria!){search(criteria:$c){found hits{titleId title issueNumberDescription releaseDate publisher{id name} series{id name}}}}';
const COMICS = '10'; // Hoopla's kindId for comics
const PAGE_SIZE = 100;
const MAX_PAGES = 3;
// An issue range wider than this ("1-5000") is a typo, not a collection.
const MAX_RANGE = 1_500;

export interface Hit {
  titleId?: string;
  title?: string;
  issueNumberDescription?: string | null;
  releaseDate?: string | null;
  publisher?: { id?: string; name?: string } | null;
  series?: { id?: string; name?: string } | null;
}

interface Series {
  id: string;
  name: string;
  title: string;
  startYear?: number;
  endYear?: number;
  publisher?: { id?: string; name?: string };
  hits: Hit[];
}

/** "1-6", " 21-27 & 29-33", "11, 28, & 56-57" -> the issue numbers; undefined if any part isn't one. */
export const parseIssues = (description?: string | null) => {
  const parts = (description ?? '').split(/[,&]/).map(part => part.trim());
  if (!parts.some(Boolean)) return undefined;
  const issues: number[] = [];
  for (const part of parts.filter(Boolean)) {
    const range = part.match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!range) return undefined;
    const from = Number(range[1]);
    const to = Number(range[2] ?? range[1]);
    if (to < from || to - from > MAX_RANGE) return undefined;
    for (let n = from; n <= to; n += 1) issues.push(n);
  }
  return issues;
};

/** A title compared without case, punctuation, or a leading "The". */
const bare = (title = '') => toTitleKey(title.replace(/^\s*the\s+/i, ''));
// "Marvel Entertainment" is Marvel and "Image Comics" is Image; "DC Comics bei Panini" isn't DC.
const publisherKey = (name = '') =>
  toTitleKey(name.replace(/\b(comics|entertainment|publishing)\b/gi, ''));
const yearOf = (date?: string | null) => Number(date?.slice(0, 4)) || undefined;

const groupSeries = (hits: Hit[]) => {
  const series = new Map<string, Series>();
  for (const hit of hits) {
    const { id, name } = hit.series ?? {};
    if (!id || !name) continue;
    if (!series.has(id)) {
      const { title, startYear, endYear } = parseVolumeName(name);
      series.set(id, {
        id,
        name,
        title,
        ...(startYear ? { startYear } : {}),
        ...(endYear ? { endYear } : {}),
        ...(hit.publisher ? { publisher: hit.publisher } : {}),
        hits: [],
      });
    }
    series.get(id)?.hits.push(hit);
  }
  return [...series.values()];
};

const firstReleased = (series: Series) => {
  const years = series.hits.flatMap(hit => yearOf(hit.releaseDate) ?? []);
  return years.length ? Math.min(...years) : undefined;
};

/** Distinct issues across the series' titles; undefined if any title's range can't be read. */
const issuesIn = (series: Series) => {
  const issues = new Set<number>();
  for (const hit of series.hits) {
    const numbers = parseIssues(hit.issueNumberDescription);
    if (!numbers) return undefined;
    numbers.forEach(n => issues.add(n));
  }
  return issues.size || undefined;
};

const label = (series: Series) =>
  `${series.name} [${series.publisher?.name ?? 'no publisher'}, first released ${firstReleased(series) ?? '?'}]`;

const entryFor = (series: Series, complete: boolean, site: string): CatalogEntry => {
  // Only every result read can count a series' issues; Hoopla ignores the slug in this URL.
  const issues = complete ? issuesIn(series) : undefined;
  return {
    nativeId: series.id,
    url: `${site}/comic/publisher/${series.publisher?.id}/series/${toSlug(series.name)}/${series.id}`,
    title: series.name,
    ...(series.startYear ? { startYear: series.startYear } : {}),
    ...(series.publisher?.name ? { publisher: series.publisher.name } : {}),
    terms: ['library'],
    ...(issues ? { issuesAvailable: issues } : {}),
  };
};

/**
 * The answer for a volume from the search results read so far (`found` is the full count).
 * Found only for one series named like the volume, from its publisher, and either named with the
 * volume's start year ("Batman (2016-)"; its end year settles "Silk (2015)" against
 * "Silk (2015-2017)"), or undated with its first title released that year and every result read.
 * A volume with no start year needs every result read and one series of its name, exactly, also
 * undated: Hoopla's "Batman Adventures (1992-1995)" may not be JRC's undated "Batman Adventures".
 */
export const resultFor = (
  hits: Hit[],
  found: number,
  volume: VolumeRef,
  site = 'https://www.hoopladigital.com'
): LookupResult => {
  const complete = hits.length >= found;
  const key = bare(volume.title);
  const titled = groupSeries(hits).filter(s => bare(s.title) === key);
  const fromPublisher = titled.filter(
    s =>
      s.publisher?.id &&
      (!volume.publisher || publisherKey(s.publisher.name) === publisherKey(volume.publisher))
  );
  let sure: Series[] = [];
  if (volume.startYear) {
    sure = fromPublisher.filter(s => s.startYear === volume.startYear);
    const sameEnd = sure.filter(s => s.endYear === volume.endYear);
    if (sameEnd.length === 1) sure = sameEnd;
    if (!sure.length && complete)
      sure = fromPublisher.filter(s => !s.startYear && firstReleased(s) === volume.startYear);
  } else if (complete && titled.length === 1 && !titled[0].startYear) {
    // Without a year to tell runs apart, "The" can: JRC has "Batman Adventures" and "The Batman Adventures".
    sure = fromPublisher.filter(s => toTitleKey(s.title) === volume.titleKey);
  }
  if (sure.length === 1) return { outcome: 'found', entry: entryFor(sure[0], complete, site) };
  if (sure.length > 1)
    return { outcome: 'inconclusive', reason: `several series: ${sure.map(label).join('; ')}` };

  // Nothing sure. A series of this name in another year is another volume; anything else might be this one.
  const otherYear = (year?: number) => !!(volume.startYear && year && year !== volume.startYear);
  const maybe = titled.filter(s => !otherYear(s.startYear));
  if (maybe.length)
    return { outcome: 'inconclusive', reason: `unsure match: ${maybe.map(label).join('; ')}` };
  const titledIds = new Set(titled.map(s => s.id));
  const elsewhere = hits.filter(hit => {
    const name = parseStoreTitle(hit.title ?? '');
    if (bare(name.title) !== key || otherYear(name.startYear)) return false;
    if (hit.series?.id && titledIds.has(hit.series.id)) return false;
    return !otherYear(parseVolumeName(hit.series?.name ?? '').startYear);
  });
  if (elsewhere.length) {
    const where = [...new Set(elsewhere.map(hit => hit.series?.name ?? 'no series'))];
    return {
      outcome: 'inconclusive',
      reason: `titles named ${volume.title} are in other series: ${where.slice(0, 5).join('; ')}`,
    };
  }
  if (!complete)
    return { outcome: 'inconclusive', reason: `read ${hits.length} of ${found} results` };
  return { outcome: 'not_found' };
};

const search = async (ctx: SourceContext, gateway: string, q: string, page: number) => {
  const variables = { c: { q, kindId: COMICS, pagination: { page, pageSize: PAGE_SIZE } } };
  const url = `${gateway}/graphql?${new URLSearchParams({ query: QUERY, variables: JSON.stringify(variables) })}`;
  let body: string;
  try {
    // The gateway's CSRF guard answers a GET only with this header; its own error message says so.
    body = (await ctx.fetchPage(url, { 'apollo-require-preflight': 'true' })).body;
  } catch (err) {
    // A 400 is the gateway rejecting the query: a field renamed or removed.
    if (err instanceof HttpStatusError && err.status === 400)
      throw new PageChangedError(`Search query rejected: ${err.body?.slice(0, 300)}`);
    throw err;
  }
  let data: {
    data?: { search?: { found?: unknown; hits?: unknown } };
    errors?: { message?: string }[];
  };
  try {
    data = JSON.parse(body);
  } catch {
    throw new PageChangedError('Search response is not JSON');
  }
  if (data.errors?.length)
    throw new PageChangedError(`Search returned errors: ${data.errors[0].message}`);
  const result = data.data?.search;
  if (typeof result?.found !== 'number' || !Array.isArray(result.hits))
    throw new PageChangedError('Search response has no hits');
  return { found: result.found, hits: result.hits as Hit[] };
};

export const hoopla = (
  gateway = process.env.HOOPLA_GATEWAY_URL ?? 'https://patron-api-gateway.hoopladigital.com',
  site = 'https://www.hoopladigital.com'
): LookupSource => ({
  kind: 'lookup',
  service: 'hoopla',
  intervalHours: 1,
  respectRobots: true,
  perRun: 50,
  minDelayMs: 3_000,
  async lookup(ctx, volume) {
    const hits: Hit[] = [];
    for (let page = 1; ; page += 1) {
      const { found, hits: more } = await search(ctx, gateway, volume.title, page);
      hits.push(...more);
      const result = resultFor(hits, found, volume, site);
      // Read on only while a page can change the answer: no match yet, or a list short enough to
      // finish, which lets a match count its issues.
      const done =
        hits.length >= found ||
        !more.length ||
        page === MAX_PAGES ||
        (result.outcome === 'found' && found > MAX_PAGES * PAGE_SIZE);
      if (done) return result;
    }
  },
});
