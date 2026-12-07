import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  checkModel,
  jobModel,
  reviewItemModel,
  volumeModel,
} from '@justreadcomics/shared-node/dist/model/catalog.js';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose, { Types } from 'mongoose';
import puppeteer from 'puppeteer';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { BACKFILLS_PER_RUN, runOnce } from '../run.js';
import { appleBooks } from '../sources/adapters/apple-books.js';
import { dcUniverseInfinite } from '../sources/adapters/dc-universe-infinite.js';
import { googlePlayBooks } from '../sources/adapters/google-play-books.js';
import {
  BlockedError,
  PageChangedError,
  type CatalogEntry,
  type CatalogSource,
  type LookupSource,
} from '../sources/types.js';

// The whole run loop against a throwaway database and a local server playing each site.
const fixture = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8');
const hasChrome = existsSync(await puppeteer.executablePath({ headless: 'shell' }));

let server: Server;
let base = '';
let mongo: MongoMemoryServer;
const routes = new Map<
  string,
  (req: import('node:http').IncomingMessage) => {
    status: number;
    type: string;
    body: string;
    headers?: Record<string, string>;
  }
>();
const ok =
  (body: string, type = 'text/html') =>
  () => ({ status: 200, type, body });
// A DC series page (a real one, trimmed) renamed: the name and start date its ComicSeries carries.
const dcSeriesPage = (name: string, startDate: string) =>
  ok(
    fixture('dcui-series-page.html')
      .replace('"name":"Absolute Batman (2024-)"', `"name":${JSON.stringify(name)}`)
      .replace('"startDate":"2024-10-09"', `"startDate":"${startDate}"`)
  );
const MYSTERY_PAGE = '/comics/series/mystery-title-2020/aaaaaaaa-0000-4000-8000-000000000004';

const ids = {
  batman2011: new Types.ObjectId(),
  batman2016: new Types.ObjectId(),
  aquaman: new Types.ObjectId(),
  saga: new Types.ObjectId(),
  dropped: new Types.ObjectId(),
  lead: new Types.ObjectId(),
  bullets: new Types.ObjectId(),
  firestorm: new Types.ObjectId(),
};
const dc = (uuid: string, status: string) => ({
  status,
  terms: ['subscription'],
  coverage: 'unknown',
  url: `https://www.dcuniverseinfinite.com/comics/series/x/${uuid}`,
  source: status === 'unverified' ? 'legacy-2023' : 'check',
  firstSeenAt: new Date('2023-10-01'),
  missedChecks: 0,
});

const seed = () =>
  volumeModel.insertMany([
    // Known by its DC UUID (a 2023 lead): the sitemap confirms it.
    {
      _id: ids.batman2011,
      title: 'BATMAN',
      titleKey: 'batman',
      slug: 'batman-2011',
      startYear: 2011,
      searchText: 'batman',
      availability: {
        'dc-universe-infinite': dc('aaaaaaaa-0000-4000-8000-000000000001', 'unverified'),
      },
    },
    // Not linked yet: matched by title and year.
    {
      _id: ids.batman2016,
      title: 'BATMAN',
      titleKey: 'batman',
      slug: 'batman-2016',
      startYear: 2016,
      searchText: 'batman',
      availability: {},
    },
    {
      _id: ids.aquaman,
      title: 'AQUAMAN',
      titleKey: 'aquaman',
      slug: 'aquaman-2011',
      startYear: 2011,
      searchText: 'aquaman',
      availability: {},
    },
    {
      _id: ids.saga,
      title: 'Saga',
      titleKey: 'saga',
      slug: 'saga-2012',
      startYear: 2012,
      searchText: 'saga',
      availability: {},
    },
    // Listed before, missing from the sitemap now: one miss, still listed.
    {
      _id: ids.dropped,
      title: 'Gone',
      titleKey: 'gone',
      slug: 'gone',
      searchText: 'gone',
      availability: {
        'dc-universe-infinite': dc('aaaaaaaa-0000-4000-8000-0000000000ff', 'listed'),
      },
    },
    // A 2023 lead the sitemap doesn't list: retired.
    {
      _id: ids.lead,
      title: 'Old Lead',
      titleKey: 'oldlead',
      slug: 'old-lead',
      searchText: 'old lead',
      availability: {
        'dc-universe-infinite': dc('aaaaaaaa-0000-4000-8000-0000000000ee', 'unverified'),
      },
    },
  ]);

const fast = <T extends object>(source: T) => ({ ...source, minDelayMs: 0 });

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri(), { dbName: 'worker-test' });
  server = createServer((req, res) => {
    const route = routes.get(new URL(req.url ?? '/', 'http://x').pathname);
    const { status, type, body, headers } = route
      ? route(req)
      : { status: 404, type: 'text/plain', body: 'not found', headers: {} };
    res.writeHead(status, { 'content-type': type, ...headers }).end(body.replaceAll('BASE', base));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  process.env.CHECK_ARTIFACTS_DIR = mkdtempSync(join(tmpdir(), 'jrc-artifacts-'));
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
  server.close();
});
beforeEach(async () => {
  await Promise.all([
    volumeModel.deleteMany({}),
    checkModel.deleteMany({}),
    reviewItemModel.deleteMany({}),
    jobModel.deleteMany({}),
  ]);
  routes.clear();
  routes.set('/robots.txt', ok('User-agent: *\nDisallow: /private/\n', 'text/plain'));
  routes.set('/sitemap.xml', ok(fixture('dcui-sitemap-index.xml'), 'application/xml'));
  routes.set(
    '/sitemap-comicseries-1.xml',
    ok(fixture('dcui-comicseries-1.xml'), 'application/xml')
  );
  // Pages for the series not linked by UUID. The fourth names itself a year off Aquaman (2011):
  // close enough to an existing volume to go to review rather than become a new one.
  routes.set(
    '/comics/series/batman-2016/aaaaaaaa-0000-4000-8000-000000000002',
    dcSeriesPage('Batman (2016-)', '2016-06-01')
  );
  routes.set(
    '/comics/series/aquaman-2011-2016/aaaaaaaa-0000-4000-8000-000000000003',
    dcSeriesPage('Aquaman (2011-2016)', '2011-09-28')
  );
  routes.set(MYSTERY_PAGE, dcSeriesPage('Aquaman (2012-2013)', '2012-05-02'));
  await seed();
});

const entry = async (id: Types.ObjectId, service = 'dc-universe-infinite') =>
  (await volumeModel.findById(id).lean())?.availability?.[service as 'dc-universe-infinite'];

describe('catalog run (DC sitemap)', () => {
  it('confirms, links, queues, and retires entries from one clean listing', async () => {
    const results = await runOnce({ sources: [fast(dcUniverseInfinite(base))] });
    expect(results['dc-universe-infinite']).toEqual({
      listed: 4,
      found: 3,
      added: 0,
      review: 1,
      gone: 0,
      failed: 0,
      missing: 2,
      duplicates: 0,
      undated: 0,
    });

    expect(await entry(ids.batman2011)).toMatchObject({
      status: 'listed',
      source: 'check',
      missedChecks: 0,
    });
    expect(await entry(ids.batman2016)).toMatchObject({
      status: 'listed',
      nativeId: 'aaaaaaaa-0000-4000-8000-000000000002',
    });
    expect(await entry(ids.aquaman)).toMatchObject({ status: 'listed' });
    expect(await entry(ids.dropped)).toMatchObject({ status: 'listed', missedChecks: 1 });
    expect(await entry(ids.lead)).toMatchObject({ status: 'removed' });
    expect(await reviewItemModel.findOne().lean()).toMatchObject({
      kind: 'new_match',
      proposed: {
        nativeId: 'aaaaaaaa-0000-4000-8000-000000000004',
        reason: 'year-mismatch',
        foundTitle: 'Aquaman (2012 - 2013)',
      },
    });
    expect(await jobModel.findById('dc-universe-infinite').lean()).toMatchObject({
      intervalHours: 168,
      lastSuccessAt: expect.any(Date),
    });
  });

  it('runs a source only when due', async () => {
    await runOnce({ sources: [fast(dcUniverseInfinite(base))] });
    expect(await runOnce({ sources: [fast(dcUniverseInfinite(base))] })).toEqual({});
  });

  it('logs a changed page with its HTML and leaves availability alone', async () => {
    routes.set(
      '/sitemap-comicseries-1.xml',
      ok('<html><body>We moved things around</body></html>')
    );
    const results = await runOnce({ sources: [fast(dcUniverseInfinite(base))] });
    expect(results['dc-universe-infinite']).toMatchObject({
      error: expect.stringMatching(/No series URLs/),
    });
    const check = await checkModel.findOne({ outcome: 'failed' }).lean();
    expect(check).toMatchObject({
      failureType: 'page_changed',
      step: 'extract',
      signature: expect.stringMatching(/^[0-9a-f]{12}$/),
    });
    expect(
      readdirSync(join(process.env.CHECK_ARTIFACTS_DIR as string, 'checks'), {
        recursive: true,
      }).join()
    ).toMatch(/\.html\.gz/);
    expect(await entry(ids.lead)).toMatchObject({ status: 'unverified' });
    expect((await jobModel.findById('dc-universe-infinite').lean())?.lastSuccessAt).toBeUndefined();
  });
});

describe('catalog safety', () => {
  it('retires nothing when one sub-sitemap comes back without series', async () => {
    routes.set(
      '/sitemap.xml',
      ok(
        fixture('dcui-sitemap-index.xml').replace(
          'sitemap-videos-1.xml',
          'sitemap-comicseries-2.xml'
        ),
        'application/xml'
      )
    );
    routes.set(
      '/sitemap-comicseries-2.xml',
      ok('<?xml version="1.0"?><urlset/>', 'application/xml')
    );
    const results = await runOnce({ sources: [fast(dcUniverseInfinite(base))] });
    expect(results['dc-universe-infinite']).toMatchObject({
      error: expect.stringMatching(/No series URLs in .*comicseries-2/),
    });
    expect(await entry(ids.lead)).toMatchObject({ status: 'unverified' });
    expect(await entry(ids.dropped)).toMatchObject({ status: 'listed', missedChecks: 0 });
  });

  it('treats a listing far smaller than the last good one as broken', async () => {
    await jobModel.create({
      _id: 'dc-universe-infinite',
      intervalHours: 168,
      stats: { listed: 100 },
    });
    const results = await runOnce({ sources: [fast(dcUniverseInfinite(base))] });
    expect(results['dc-universe-infinite']).toMatchObject({
      error: expect.stringMatching(/shrank from 100 to 4/),
    });
    expect(await entry(ids.lead)).toMatchObject({ status: 'unverified' });
  });

  it('accepts a smaller listing as the new baseline after three runs in a row agree on it', async () => {
    await jobModel.create({
      _id: 'dc-universe-infinite',
      intervalHours: 168,
      stats: { listed: 100 },
    });
    const outcomes: unknown[] = [];
    for (let run = 1; run <= 3; run += 1) {
      await jobModel.updateOne(
        { _id: 'dc-universe-infinite' },
        { $set: { lastRunAt: new Date(0) } }
      );
      outcomes.push(
        (await runOnce({ sources: [fast(dcUniverseInfinite(base))] }))['dc-universe-infinite']
      );
      if (run < 3) expect(await entry(ids.lead)).toMatchObject({ status: 'unverified' });
    }
    expect(outcomes[0]).toMatchObject({ error: expect.stringMatching(/shrank.*run 1 of 3/) });
    expect(outcomes[1]).toMatchObject({ error: expect.stringMatching(/shrank.*run 2 of 3/) });
    expect(outcomes[2]).toMatchObject({ listed: 4 });
    const job = await jobModel.findById('dc-universe-infinite').lean();
    expect(job).toMatchObject({ stats: { listed: 4 } });
    expect(job?.lastError).toBeUndefined();
    expect(job?.shrinkRuns).toBeUndefined();
    // The smaller listing now retires what it leaves out.
    expect(await entry(ids.lead)).toMatchObject({ status: 'removed' });
  });

  it('starts the shrink count over after a failure that is not the shrink guard', async () => {
    await jobModel.create({ _id: 'globalcomix', intervalHours: 168, stats: { listed: 1000 } });
    const listOf = (size: number, fail = false): CatalogSource => ({
      kind: 'catalog',
      service: 'globalcomix',
      intervalHours: 168,
      respectRobots: false,
      minDelayMs: 0,
      knownTitlesOnly: true,
      async *list() {
        if (fail) throw new PageChangedError('The page changed');
        for (let n = 0; n < size; n += 1)
          yield { nativeId: String(n), url: `https://gc.example/c/${n}`, title: `Nothing ${n}` };
      },
    });
    const due = () =>
      jobModel.updateOne({ _id: 'globalcomix' }, { $set: { lastRunAt: new Date(0) } });
    await runOnce({ sources: [listOf(800)] });
    expect(await jobModel.findById('globalcomix').lean()).toMatchObject({ shrinkRuns: 1 });
    await due();
    await runOnce({ sources: [listOf(800, true)] });
    expect((await jobModel.findById('globalcomix').lean())?.shrinkRuns).toBeUndefined();
  });

  it('keeps the shrink count through a run the time budget cut short', async () => {
    await jobModel.create({ _id: 'globalcomix', intervalHours: 168, stats: { listed: 1000 } });
    const listOf = (size: number): CatalogSource => ({
      kind: 'catalog',
      service: 'globalcomix',
      intervalHours: 168,
      respectRobots: false,
      minDelayMs: 0,
      knownTitlesOnly: true,
      async *list() {
        for (let n = 0; n < size; n += 1)
          yield { nativeId: String(n), url: `https://gc.example/c/${n}`, title: `Nothing ${n}` };
      },
    });
    await runOnce({ sources: [listOf(800)] });
    await jobModel.updateOne({ _id: 'globalcomix' }, { $set: { lastRunAt: new Date(0) } });
    await runOnce({ sources: [listOf(800)], budgetMs: -1 });
    expect(await jobModel.findById('globalcomix').lean()).toMatchObject({
      shrinkSize: 800,
      shrinkRuns: 1,
    });
  });

  it('starts the shrink count over when a run is cut off after passing the size guard', async () => {
    await jobModel.create({ _id: 'globalcomix', intervalHours: 168, stats: { listed: 1000 } });
    const listOf = (size: number, lingerMs = 0): CatalogSource => ({
      kind: 'catalog',
      service: 'globalcomix',
      intervalHours: 168,
      respectRobots: false,
      minDelayMs: 0,
      knownTitlesOnly: true,
      async *list() {
        for (let n = 0; n < size; n += 1)
          yield { nativeId: String(n), url: `https://gc.example/c/${n}`, title: `Nothing ${n}` };
        // Past the run's deadline by the time the miss loop starts.
        if (lingerMs) await new Promise(resolve => setTimeout(resolve, lingerMs));
      },
    });
    await runOnce({ sources: [listOf(800)] });
    expect(await jobModel.findById('globalcomix').lean()).toMatchObject({ shrinkRuns: 1 });
    await jobModel.updateOne({ _id: 'globalcomix' }, { $set: { lastRunAt: new Date(0) } });
    // A full-size listing passes the guard; the budget runs out in the miss loop.
    const results = await runOnce({ sources: [listOf(950, 150)], budgetMs: 100 });
    expect(results.globalcomix).toMatchObject({ error: expect.stringMatching(/recording misses/) });
    expect((await jobModel.findById('globalcomix').lean())?.shrinkRuns).toBeUndefined();
  });

  it('writes the new baseline when a shrink is accepted, even if the run is then cut off', async () => {
    await jobModel.create({ _id: 'globalcomix', intervalHours: 168, stats: { listed: 1000 } });
    const listOf = (size: number, lingerMs = 0): CatalogSource => ({
      kind: 'catalog',
      service: 'globalcomix',
      intervalHours: 168,
      respectRobots: false,
      minDelayMs: 0,
      knownTitlesOnly: true,
      async *list() {
        for (let n = 0; n < size; n += 1)
          yield { nativeId: String(n), url: `https://gc.example/c/${n}`, title: `Nothing ${n}` };
        if (lingerMs) await new Promise(resolve => setTimeout(resolve, lingerMs));
      },
    });
    for (const [run, linger, budget] of [
      [1, 0, undefined],
      [2, 0, undefined],
      [3, 150, 100],
    ] as const) {
      await jobModel.updateOne({ _id: 'globalcomix' }, { $set: { lastRunAt: new Date(0) } });
      const results = await runOnce({ sources: [listOf(800, linger)], budgetMs: budget });
      if (run === 3)
        expect(results.globalcomix).toMatchObject({
          error: expect.stringMatching(/recording misses/),
        });
    }
    expect(await jobModel.findById('globalcomix').lean()).toMatchObject({ stats: { listed: 800 } });
    await jobModel.updateOne({ _id: 'globalcomix' }, { $set: { lastRunAt: new Date(0) } });
    expect((await runOnce({ sources: [listOf(800)] })).globalcomix).toMatchObject({ listed: 800 });
  });

  it("doesn't chain small shrinks into a large one", async () => {
    await jobModel.create({ _id: 'globalcomix', intervalHours: 168, stats: { listed: 1000 } });
    const listOf = (size: number): CatalogSource => ({
      kind: 'catalog',
      service: 'globalcomix',
      intervalHours: 168,
      respectRobots: false,
      minDelayMs: 0,
      knownTitlesOnly: true,
      async *list() {
        for (let n = 0; n < size; n += 1)
          yield { nativeId: String(n), url: `https://gc.example/c/${n}`, title: `Nothing ${n}` };
      },
    });
    // Each size is within 10% of the one before, but 730 is far below where the slide began.
    const results = [];
    for (const size of [880, 800, 730]) {
      await jobModel.updateOne({ _id: 'globalcomix' }, { $set: { lastRunAt: new Date(0) } });
      results.push((await runOnce({ sources: [listOf(size)] })).globalcomix);
    }
    expect(results[1]).toMatchObject({ error: expect.stringMatching(/run 2 of 3/) });
    expect(results[2]).toMatchObject({ error: expect.stringMatching(/run 1 of 3/) });
  });

  it('leaves a skipped row when the time budget cuts a run off, and changes nothing', async () => {
    const results = await runOnce({ sources: [fast(dcUniverseInfinite(base))], budgetMs: 0 });
    expect(results['dc-universe-infinite']).toMatchObject({
      error: expect.stringMatching(/stopped mid-listing/),
    });
    expect(await checkModel.findOne({ service: 'dc-universe-infinite' }).lean()).toMatchObject({
      outcome: 'skipped',
      step: 'fetch',
    });
    expect(await entry(ids.lead)).toMatchObject({ status: 'unverified' });
  });

  it('waits a full interval after a block, at most a day after other failures', async () => {
    const hourAgo = new Date(Date.now() - 3_600_000);
    await jobModel.create({
      _id: 'dc-universe-infinite',
      intervalHours: 168,
      lastRunAt: hourAgo,
      lastError: 'blocked: HTTP 403',
    });
    expect(await runOnce({ sources: [fast(dcUniverseInfinite(base))] })).toEqual({});
    await jobModel.updateOne(
      { _id: 'dc-universe-infinite' },
      { $set: { lastError: 'HTTP 500', lastRunAt: new Date(Date.now() - 25 * 3_600_000) } }
    );
    expect(await runOnce({ sources: [fast(dcUniverseInfinite(base))] })).toHaveProperty(
      'dc-universe-infinite'
    );
  });
});

describe('adding new series', () => {
  it('names a series JRC lacks from its own page and adds it', async () => {
    routes.set(MYSTERY_PAGE, dcSeriesPage('Mystery Title (2020-2021)', '2020-01-08'));
    const results = await runOnce({ sources: [fast(dcUniverseInfinite(base))] });
    expect(results['dc-universe-infinite']).toMatchObject({ found: 3, added: 1, review: 0 });
    expect(await volumeModel.findOne({ titleKey: 'mysterytitle' }).lean()).toMatchObject({
      title: 'Mystery Title',
      startYear: 2020,
      endYear: 2021,
      publisher: 'DC',
      availability: { 'dc-universe-infinite': { status: 'listed' } },
    });
  });

  it('with knownTitlesOnly, skips a title JRC lacks without reading its page', async () => {
    routes.delete(MYSTERY_PAGE);
    const source = { ...fast(dcUniverseInfinite(base)), knownTitlesOnly: true };
    const results = await runOnce({ sources: [source] });
    expect(results['dc-universe-infinite']).toMatchObject({
      listed: 4,
      found: 3,
      added: 0,
      review: 0,
      gone: 0,
    });
  });

  it('skips a listed series whose page is gone', async () => {
    routes.delete(MYSTERY_PAGE);
    const results = await runOnce({ sources: [fast(dcUniverseInfinite(base))] });
    expect(results['dc-universe-infinite']).toMatchObject({
      found: 3,
      added: 0,
      review: 0,
      gone: 1,
    });
  });

  it('logs an unreadable series page and carries on with the listing', async () => {
    routes.set(MYSTERY_PAGE, ok('<html><head><title>DC</title></head></html>'));
    const results = await runOnce({ sources: [fast(dcUniverseInfinite(base))] });
    expect(results['dc-universe-infinite']).toMatchObject({ found: 3, failed: 1, missing: 2 });
    expect(await checkModel.findOne({ outcome: 'failed' }).lean()).toMatchObject({
      failureType: 'page_changed',
      step: 'extract',
      url: `${base}${MYSTERY_PAGE}`,
    });
  });

  it('skips a series whose page now redirects elsewhere', async () => {
    routes.set(MYSTERY_PAGE, () => ({
      status: 301,
      type: 'text/html',
      body: '',
      headers: { location: '/comics' },
    }));
    routes.set('/comics', ok('<html><head><title>Comics</title></head></html>'));
    const results = await runOnce({ sources: [fast(dcUniverseInfinite(base))] });
    expect(results['dc-universe-infinite']).toMatchObject({ gone: 1, failed: 0 });
  });

  it('stops the source when a series page is blocked', async () => {
    routes.set(MYSTERY_PAGE, () => ({ status: 403, type: 'text/html', body: 'Forbidden' }));
    const results = await runOnce({ sources: [fast(dcUniverseInfinite(base))] });
    expect(results['dc-universe-infinite']).toMatchObject({ error: expect.stringMatching(/403/) });
    expect(await entry(ids.lead)).toMatchObject({ status: 'unverified' });
  });
});

describe('an undated volume linked to DC Universe Infinite', () => {
  it("takes its start year from DC's series page", async () => {
    const _id = new Types.ObjectId();
    await volumeModel.create({
      _id,
      title: 'AQUAMAN CLASSIC',
      titleKey: 'aquamanclassic',
      slug: 'aquaman-classic',
      searchText: 'aquaman classic',
      availability: {
        'dc-universe-infinite': dc('aaaaaaaa-0000-4000-8000-000000000003', 'unverified'),
      },
    });
    await runOnce({ sources: [fast(dcUniverseInfinite(base))] });
    expect((await volumeModel.findById(_id).lean())?.startYear).toBe(2011);
  });
});

describe('backfilling years from DC series pages', () => {
  it('reads each undated volume page once, and no more than the cap per run', async () => {
    const count = BACKFILLS_PER_RUN + 1;
    const uuid = (n: number) => `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const pages = new Map<string, number>();
    const locs = Array.from({ length: count }, (_, n) => {
      const path = `/comics/series/undated-${n}/${uuid(n)}`;
      // A page that names no year: nothing to backfill, and nothing to retry next week.
      routes.set(path, () => {
        pages.set(path, (pages.get(path) ?? 0) + 1);
        return { status: 200, type: 'text/html', body: dcSeriesPage('Undated', '')().body };
      });
      return `<url><loc>BASE${path}</loc></url>`;
    });
    routes.set(
      '/sitemap-comicseries-1.xml',
      ok(`<urlset>${locs.join('')}</urlset>`, 'application/xml')
    );
    await volumeModel.insertMany(
      Array.from({ length: count }, (_, n) => ({
        title: `UNDATED ${n}`,
        titleKey: `undated${n}`,
        slug: `undated-${n}`,
        searchText: `undated ${n}`,
        availability: { 'dc-universe-infinite': dc(uuid(n), 'unverified') },
      }))
    );
    const rerun = async () => {
      await jobModel.deleteMany({});
      await runOnce({ sources: [fast(dcUniverseInfinite(base))] });
    };
    await rerun();
    expect([...pages.values()].reduce((a, b) => a + b, 0)).toBe(BACKFILLS_PER_RUN);
    await rerun();
    await rerun();
    expect(pages.size).toBe(count);
    expect(Math.max(...pages.values())).toBe(1);
  });
});

describe('a failed series-page read during the year backfill', () => {
  it('waits for its retry-after date, then is read again', async () => {
    const _id = new Types.ObjectId();
    const page = '/comics/series/aquaman/aaaaaaaa-0000-4000-8000-000000000003';
    routes.set(
      '/sitemap-comicseries-1.xml',
      ok(`<urlset><url><loc>BASE${page}</loc></url></urlset>`, 'application/xml')
    );
    let serverError = true;
    let reads = 0;
    routes.set(page, req => {
      reads += 1;
      return serverError
        ? { status: 500, type: 'text/html', body: 'Server Error' }
        : dcSeriesPage('Aquaman (2011-2016)', '2011-09-28')(req);
    });
    await volumeModel.create({
      _id,
      title: 'AQUAMAN CLASSIC',
      titleKey: 'aquamanclassic',
      slug: 'aquaman-classic',
      searchText: 'aquaman classic',
      availability: {
        'dc-universe-infinite': dc('aaaaaaaa-0000-4000-8000-000000000003', 'unverified'),
      },
    });
    const rerun = async () => {
      await jobModel.deleteMany({});
      await runOnce({ sources: [fast(dcUniverseInfinite(base))] });
    };
    await rerun();
    const failed = await volumeModel.findById(_id).lean();
    expect(failed).not.toHaveProperty('startYearCheckedAt');
    // An HTTP error is a fetch failure, not an extract one.
    expect(
      await checkModel.countDocuments({ service: 'dc-universe-infinite', step: 'extract' })
    ).toBe(0);
    expect(failed?.startYearRetryAfter?.getTime()).toBeGreaterThan(Date.now() + 6 * 24 * 3_600_000);
    // Still waiting: a page that keeps failing doesn't take a slot (or a request) every run.
    serverError = false;
    await rerun();
    expect(reads).toBe(1);
    await volumeModel.updateOne(
      { _id },
      { $set: { startYearRetryAfter: new Date(Date.now() - 1000) } }
    );
    await rerun();
    expect((await volumeModel.findById(_id).lean())?.startYear).toBe(2011);
  });
});

describe('an unparsed series page during the year backfill', () => {
  it.each([
    ['404', () => ({ status: 404, type: 'text/html', body: 'Not Found' })],
    [
      'a redirect off the series',
      () => ({ status: 302, type: 'text/html', body: '', headers: { location: '/comics' } }),
    ],
  ])('%s leaves the volume unchecked with a retry-after date', async (_label, answer) => {
    const page = '/comics/series/aquaman/aaaaaaaa-0000-4000-8000-000000000003';
    routes.set(
      '/sitemap-comicseries-1.xml',
      ok(`<urlset><url><loc>BASE${page}</loc></url></urlset>`, 'application/xml')
    );
    routes.set(page, answer);
    routes.set('/comics', ok('<html><head><title>Comics</title></head></html>'));
    const _id = new Types.ObjectId();
    await volumeModel.create({
      _id,
      title: 'AQUAMAN CLASSIC',
      titleKey: 'aquamanclassic',
      slug: 'aquaman-classic',
      searchText: 'aquaman classic',
      availability: {
        'dc-universe-infinite': dc('aaaaaaaa-0000-4000-8000-000000000003', 'unverified'),
      },
    });
    await runOnce({ sources: [fast(dcUniverseInfinite(base))] });
    const volume = await volumeModel.findById(_id).lean();
    expect(volume).not.toHaveProperty('startYearCheckedAt');
    expect(volume?.startYearRetryAfter).toBeInstanceOf(Date);
    // A page that is gone for good shows in the failure log, not only as an undated volume.
    expect(
      await checkModel.countDocuments({
        service: 'dc-universe-infinite',
        message: /gone or moved/,
      })
    ).toBe(1);
  });
});

describe('backfilling a year another volume already has', () => {
  it('leaves the year unwritten, logs why, and does not retry every run', async () => {
    const page = '/comics/series/aquaman/aaaaaaaa-0000-4000-8000-000000000003';
    routes.set(
      '/sitemap-comicseries-1.xml',
      ok(`<urlset><url><loc>BASE${page}</loc></url></urlset>`, 'application/xml')
    );
    let reads = 0;
    routes.set(page, req => {
      reads += 1;
      return dcSeriesPage('Aquaman (2011-2016)', '2011-09-28')(req);
    });
    const _id = new Types.ObjectId();
    await volumeModel.create({
      _id,
      title: 'AQUAMAN',
      titleKey: 'aquaman',
      slug: 'aquaman-undated',
      searchText: 'aquaman',
      availability: {
        'dc-universe-infinite': dc('aaaaaaaa-0000-4000-8000-000000000003', 'unverified'),
      },
    });
    const rerun = async () => {
      await jobModel.deleteMany({});
      await runOnce({ sources: [fast(dcUniverseInfinite(base))] });
    };
    await rerun(); // the seeded AQUAMAN (2011) already has this title and year
    const volume = await volumeModel.findById(_id).lean();
    expect(volume?.startYear).toBeUndefined();
    expect(volume?.startYearCheckedAt).toBeInstanceOf(Date);
    expect(
      await checkModel.countDocuments({
        service: 'dc-universe-infinite',
        volumeId: _id,
        message: /would duplicate/,
      })
    ).toBe(1);
    await rerun();
    expect(reads).toBe(1);
  });
});

describe('backfilling when volumes share a link or a title', () => {
  const pageRoute = () => {
    const page = '/comics/series/aquaman/aaaaaaaa-0000-4000-8000-000000000003';
    const hits = { n: 0 };
    routes.set(
      '/sitemap-comicseries-1.xml',
      ok(`<urlset><url><loc>BASE${page}</loc></url></urlset>`, 'application/xml')
    );
    routes.set(page, req => {
      hits.n += 1;
      return dcSeriesPage('Aquaman (2011-2016)', '2011-09-28')(req);
    });
    return hits;
  };
  const linked = (title: string, publisher?: string) => ({
    _id: new Types.ObjectId(),
    title,
    titleKey: title.toLowerCase().replace(/\W/g, ''),
    slug: title.toLowerCase().replace(/\W/g, '-'),
    searchText: title.toLowerCase(),
    ...(publisher ? { publisher } : {}),
    availability: {
      'dc-universe-infinite': dc('aaaaaaaa-0000-4000-8000-000000000003', 'unverified'),
    },
  });

  it("isn't blocked by another publisher's volume with the same title and year", async () => {
    const hits = pageRoute();
    // The seeded AQUAMAN (2011) belongs to Marvel in this story; the undated one is DC's.
    await volumeModel.updateOne({ _id: ids.aquaman }, { $set: { publisher: 'Marvel' } });
    const dcAquaman = { ...linked('AQUAMAN', 'DC'), slug: 'aquaman-dc' };
    await volumeModel.create(dcAquaman);
    await runOnce({ sources: [fast(dcUniverseInfinite(base))] });
    expect((await volumeModel.findById(dcAquaman._id).lean())?.startYear).toBe(2011);
    expect(hits.n).toBe(1);
  });

  it('reads the page once when one ID links several undated volumes', async () => {
    const hits = pageRoute();
    const [a, b] = [linked('AQUAMAN ONE'), linked('AQUAMAN TWO')];
    await volumeModel.create([a, b]);
    await runOnce({ sources: [fast(dcUniverseInfinite(base))] });
    expect(hits.n).toBe(1);
    expect((await volumeModel.findById(a._id).lean())?.startYear).toBe(2011);
    expect((await volumeModel.findById(b._id).lean())?.startYear).toBe(2011);
  });
});

describe('undated volumes', () => {
  // A stand-in catalog source that lists these entries.
  const listing = (entries: CatalogEntry[], extra: Partial<CatalogSource> = {}): CatalogSource => ({
    kind: 'catalog',
    service: 'globalcomix',
    intervalHours: 168,
    respectRobots: false,
    minDelayMs: 0,
    async *list() {
      yield* entries;
    },
    ...extra,
  });
  const listed = (nativeId: string, title: string) => ({
    nativeId,
    url: `https://gc.example/c/${nativeId}`,
    title,
    publisher: 'DC',
  });
  const entries = [
    listed('1', '100 Bullets (1999-)'),
    listed('2', 'Firestorm (1978-)'),
    listed('3', 'Firestorm (2004-)'),
  ];
  beforeEach(async () => {
    await volumeModel.insertMany(
      [
        [ids.bullets, '100 BULLETS', '100bullets'],
        [ids.firestorm, 'FIRESTORM', 'firestorm'],
      ].map(([_id, title, titleKey]) => ({
        _id,
        title,
        titleKey,
        slug: titleKey,
        publisher: 'DC',
        searchText: String(title).toLowerCase(),
        availability: {},
      }))
    );
  });

  it('writes nothing for an undated volume that matches only by title', async () => {
    const results = await runOnce({ sources: [listing(entries)] });
    expect(results.globalcomix).toMatchObject({ listed: 3, found: 0, review: 0, undated: 3 });
    expect(await entry(ids.bullets, 'globalcomix')).toBeUndefined();
    expect(await entry(ids.firestorm, 'globalcomix')).toBeUndefined();
    expect(await reviewItemModel.countDocuments()).toBe(0);
  });

  it('keeps normal miss counting for an entry the undated volume already has', async () => {
    const url = 'https://gc.example/series/bullets-old';
    await volumeModel.updateOne(
      { _id: ids.bullets },
      {
        $set: {
          'availability.globalcomix': {
            status: 'listed',
            terms: ['free'],
            coverage: 'unknown',
            url,
            source: 'review',
            firstSeenAt: new Date('2023-10-01'),
            lastCheckedAt: new Date('2023-10-01'),
            missedChecks: 0,
          },
        },
      }
    );
    // The listing no longer has its URL, only a dated series of the same title.
    await runOnce({ sources: [listing(entries)] });
    expect(await entry(ids.bullets, 'globalcomix')).toMatchObject({
      status: 'listed',
      url,
      missedChecks: 1,
    });
    await jobModel.deleteMany({});
    await volumeModel.updateOne(
      { _id: ids.bullets },
      { $set: { 'availability.globalcomix.lastCheckedAt': new Date('2023-10-01') } }
    );
    await runOnce({ sources: [listing(entries)] });
    expect(await entry(ids.bullets, 'globalcomix')).toMatchObject({ status: 'removed', url });
  });

  it('links the year-matched series once the volume has a start year', async () => {
    await runOnce({ sources: [listing(entries)] });
    expect(await entry(ids.bullets, 'globalcomix')).toBeUndefined();
    await volumeModel.updateOne({ _id: ids.bullets }, { $set: { startYear: 1999 } });
    await jobModel.deleteMany({});
    await runOnce({ sources: [listing(entries)] });
    expect(await entry(ids.bullets, 'globalcomix')).toMatchObject({
      status: 'listed',
      nativeId: '1',
    });
  });

  it("with knownTitlesOnly, drops what it isn't sure of instead of reviewing it", async () => {
    const source = listing([...entries, listed('4', 'Batman (1940-)')], { knownTitlesOnly: true });
    const results = await runOnce({ sources: [source] });
    expect(results.globalcomix).toMatchObject({ listed: 4, found: 0, review: 0 });
    expect(await reviewItemModel.countDocuments()).toBe(0);
  });
});

describe('a long listing near the deadline', () => {
  it("skips the source for this run instead of starting a listing it can't finish", async () => {
    const source = { ...fast(dcUniverseInfinite(base)), listingMs: 60_000 };
    const results = await runOnce({ sources: [source], budgetMs: 30_000 });
    expect(results['dc-universe-infinite']).toMatchObject({
      error: expect.stringMatching(/not enough/),
    });
    expect(
      await checkModel.findOne({ service: 'dc-universe-infinite', outcome: 'skipped' }).lean()
    ).toBeTruthy();
    expect(
      await checkModel.countDocuments({ service: 'dc-universe-infinite', outcome: 'found' })
    ).toBe(0);
  });
});

describe('lookup run (Apple Books)', () => {
  it('finds the volume, counts issues, and remembers when each volume was checked', async () => {
    routes.set('/search', ok(fixture('itunes-search-saga.json'), 'application/json'));
    await volumeModel.updateOne(
      { _id: ids.saga },
      { $set: { checkRequestedAt: new Date(Date.now() - 1000) } }
    );
    const results = await runOnce({ sources: [{ ...fast(appleBooks(base)), perRun: 2 }] });
    expect(results['apple-books']).toMatchObject({ checked: 3, inconclusive: 1 });
    // Only undated items for a volume with a year: no answer, and nothing for review.
    expect(
      await checkModel.findOne({ service: 'apple-books', volumeId: ids.saga }).lean()
    ).toMatchObject({ outcome: 'skipped', message: 'unsure match: Saga #1' });
    expect(await reviewItemModel.countDocuments({ service: 'apple-books' })).toBe(0);
    expect((await volumeModel.findById(ids.saga).lean())?.checkRequestedAt).toBeUndefined();
    expect(await volumeModel.countDocuments({ 'lastChecked.apple-books': { $exists: true } })).toBe(
      3
    );
  });

  it('stops a blocked source for the run instead of retrying', async () => {
    routes.set('/search', () => ({ status: 403, type: 'text/html', body: 'Forbidden' }));
    await volumeModel.updateOne(
      { _id: ids.saga },
      { $set: { checkRequestedAt: new Date(Date.now() - 1000) } }
    );
    const results = await runOnce({ sources: [{ ...fast(appleBooks(base)), perRun: 5 }] });
    // A blocked run is a failed run: /health/jobs sees it, and nothing moves in the rotation.
    expect(results['apple-books']).toMatchObject({ error: expect.stringMatching(/^blocked/) });
    expect(await checkModel.countDocuments({ service: 'apple-books' })).toBe(1);
    expect(await checkModel.findOne({ service: 'apple-books' }).lean()).toMatchObject({
      failureType: 'blocked',
      step: 'fetch',
    });
    expect((await jobModel.findById('apple-books').lean())?.lastSuccessAt).toBeUndefined();
    expect(await volumeModel.countDocuments({ 'lastChecked.apple-books': { $exists: true } })).toBe(
      0
    );
    // The block counts as this source's attempt at the admin's request.
    expect((await volumeModel.findById(ids.saga).lean())?.checkRequestedAt).toBeUndefined();
  });
});

describe('lookup safety', () => {
  it('leaves a listing alone when a capped result list cannot settle it', async () => {
    const capped = {
      resultCount: 200,
      results: Array.from({ length: 200 }, (_, i) => ({
        trackId: i,
        trackName: `Batman Beyond #${i}`,
        trackViewUrl: 'https://x',
        genres: ['Comics & Graphic Novels'],
      })),
    };
    routes.set('/search', ok(JSON.stringify(capped), 'application/json'));
    await volumeModel.updateMany(
      { _id: { $ne: ids.batman2016 } },
      { $set: { 'lastChecked.apple-books': new Date() } }
    );
    await volumeModel.updateOne(
      { _id: ids.batman2016 },
      {
        $set: {
          'availability.apple-books': {
            ...dc('x', 'listed'),
            url: 'https://books.apple.com/x',
            missedChecks: 1,
          },
        },
      }
    );
    const results = await runOnce({ sources: [{ ...fast(appleBooks(base)), perRun: 1 }] });
    expect(results['apple-books']).toMatchObject({ inconclusive: 1 });
    expect(await entry(ids.batman2016, 'apple-books')).toMatchObject({
      status: 'listed',
      missedChecks: 1,
    });
    expect(await checkModel.findOne({ service: 'apple-books' }).lean()).toMatchObject({
      outcome: 'skipped',
    });
  });

  it('sends the Google key as a header, never in the URL', async () => {
    process.env.GOOGLE_BOOKS_KEY = 'secret-key';
    let seen: { url?: string; key?: string } = {};
    routes.set('/books/v1/volumes', req => {
      seen = { url: req.url, key: String(req.headers['x-goog-api-key']) };
      return { status: 200, type: 'application/json', body: fixture('google-books-saga.json') };
    });
    try {
      await runOnce({ sources: [{ ...fast(googlePlayBooks(base)), perRun: 1 }] });
    } finally {
      delete process.env.GOOGLE_BOOKS_KEY;
    }
    expect(seen.key).toBe('secret-key');
    expect(seen.url).not.toContain('secret-key');
    expect(JSON.stringify(await checkModel.find().lean())).not.toContain('secret-key');
  });
});

describe('review proposals', () => {
  it("doesn't re-propose a listing Mike rejected", async () => {
    await runOnce({ sources: [fast(dcUniverseInfinite(base))] });
    const item = await reviewItemModel.findOne().lean();
    await reviewItemModel.updateOne(
      { _id: item?._id },
      { $set: { status: 'rejected', reviewedAt: new Date(), rejectReason: 'not a comic' } }
    );
    await jobModel.deleteMany({});
    await runOnce({ sources: [fast(dcUniverseInfinite(base))] });
    expect(await reviewItemModel.countDocuments()).toBe(1);
  });

  it('saves no page for a catalog proposal (the page is the whole listing)', async () => {
    await runOnce({ sources: [fast(dcUniverseInfinite(base))] });
    const proposal = await checkModel.findOne({ step: 'match', message: /^review:/ }).lean();
    expect(proposal).toMatchObject({ outcome: 'found' });
    expect(proposal?.artifacts).toBeUndefined();
  });
});

describe.skipIf(!hasChrome)('browser path', { timeout: 60_000 }, () => {
  it('renders a JavaScript-built page and extracts from it', async () => {
    routes.set('/series', ok(fixture('js-rendered.html')));
    const rendered: LookupSource = {
      kind: 'lookup',
      service: 'webtoon',
      intervalHours: 1,
      respectRobots: true,
      minDelayMs: 0,
      perRun: 1,
      async lookup(ctx, volume) {
        const page = await ctx.renderPage(`${base}/series`, p => p.waitForSelector('#series li'));
        const [, id, issues, title] =
          page.body.match(/data-id="([^"]+)" data-issues="(\d+)">([^<]+)</) ?? [];
        if (title !== `${volume.title} (${volume.startYear})`) return { outcome: 'not_found' };
        return {
          outcome: 'found',
          entry: { nativeId: id, url: page.url, issuesAvailable: Number(issues) },
        };
      },
    };
    await volumeModel.updateMany(
      { _id: { $ne: ids.saga } },
      { $set: { 'lastChecked.webtoon': new Date() } }
    );
    const results = await runOnce({ sources: [rendered] });
    expect(results.webtoon).toMatchObject({ found: 1 });
    expect(await entry(ids.saga, 'webtoon')).toMatchObject({
      status: 'listed',
      issuesAvailable: 7,
      terms: ['free'],
    });
  });
});

describe('an admin check request', () => {
  const lookupSource = (service: 'apple-books' | 'hoopla', lookup: LookupSource['lookup']) =>
    ({
      kind: 'lookup',
      service,
      intervalHours: 1,
      respectRobots: false,
      minDelayMs: 0,
      perRun: 1,
      lookup,
    }) satisfies LookupSource;
  const justSucceeded = () =>
    jobModel.updateMany(
      {},
      { $set: { lastSuccessAt: new Date(), lastRunAt: new Date() }, $unset: { lastError: '' } }
    );

  it('clears after each lookup source tries it once, even when one source fails on it', async () => {
    await volumeModel.updateOne(
      { _id: ids.saga },
      { $set: { checkRequestedAt: new Date(Date.now() - 1000) } }
    );
    const calls = { good: 0, bad: 0 };
    const good = lookupSource('apple-books', async (_ctx, volume) => {
      if (volume.id === String(ids.saga)) calls.good += 1;
      return { outcome: 'not_found' };
    });
    const bad = lookupSource('hoopla', async (_ctx, volume) => {
      if (volume.id === String(ids.saga)) calls.bad += 1;
      throw new PageChangedError('Search response has no hits');
    });
    for (let run = 0; run < 3; run += 1) {
      await justSucceeded();
      await runOnce({ sources: [good, bad] });
    }
    expect(calls).toEqual({ good: 1, bad: 1 });
    expect((await volumeModel.findById(ids.saga).lean())?.checkRequestedAt).toBeUndefined();
  });

  it('clears without a paused source, which never runs', async () => {
    await volumeModel.updateOne(
      { _id: ids.saga },
      { $set: { checkRequestedAt: new Date(Date.now() - 1000) } }
    );
    await jobModel.create({
      _id: 'hoopla',
      intervalHours: 1,
      pausedAt: new Date(),
      lastError: 'blocked: HTTP 403 from https://site/y',
    });
    const good = lookupSource('apple-books', async () => ({ outcome: 'not_found' }));
    const paused = lookupSource('hoopla', async () => ({ outcome: 'not_found' }));
    await runOnce({ sources: [good, paused] });
    expect((await volumeModel.findById(ids.saga).lean())?.checkRequestedAt).toBeUndefined();
  });

  it('retries a failed requested volume in 3 days, not at the back of the rotation', async () => {
    await volumeModel.updateOne(
      { _id: ids.saga },
      { $set: { checkRequestedAt: new Date(Date.now() - 1000) } }
    );
    const bad = lookupSource('apple-books', async (_ctx, volume) => {
      if (volume.id === String(ids.saga)) throw new PageChangedError('Search response has no hits');
      return { outcome: 'not_found' };
    });
    await runOnce({ sources: [bad] });
    const volume = await volumeModel.findById(ids.saga).lean();
    expect(volume?.checkRequestedAt).toBeUndefined();
    expect(
      Date.now() - (volume?.lastChecked?.['apple-books']?.getTime() ?? Date.now())
    ).toBeGreaterThan(24 * 3_600_000);
  });

  it("isn't held off by a run that was only cut short", async () => {
    await volumeModel.updateOne(
      { _id: ids.saga },
      { $set: { checkRequestedAt: new Date(Date.now() - 1000) } }
    );
    let asked = 0;
    const source = lookupSource('apple-books', async (_ctx, volume) => {
      if (volume.id === String(ids.saga)) asked += 1;
      return { outcome: 'not_found' };
    });
    await runOnce({ sources: [source], budgetMs: -1 });
    expect(await jobModel.findById('apple-books').lean()).toMatchObject({ cutOff: true });
    expect(asked).toBe(0);
    await runOnce({ sources: [source] });
    expect(asked).toBe(1);
  });

  it("isn't brought forward past a block's backoff by a later cut-off run", async () => {
    await volumeModel.updateOne(
      { _id: ids.saga },
      { $set: { checkRequestedAt: new Date(Date.now() - 1000) } }
    );
    let calls = 0;
    const source = lookupSource('apple-books', async () => {
      calls += 1;
      return { outcome: 'not_found' };
    });
    // Blocked once, then cut short: the cut-off run left the block count in place.
    await jobModel.create({
      _id: 'apple-books',
      intervalHours: 1,
      lastRunAt: new Date(),
      lastError: 'apple-books: no time left in this run',
      cutOff: true,
      blockedRuns: 1,
    });
    await runOnce({ sources: [source] });
    expect(calls).toBe(0);
  });

  it("doesn't bring a failed source forward past its backoff", async () => {
    await volumeModel.updateOne(
      { _id: ids.saga },
      { $set: { checkRequestedAt: new Date(Date.now() - 1000) } }
    );
    let calls = 0;
    const source = lookupSource('apple-books', async () => {
      calls += 1;
      return { outcome: 'not_found' };
    });
    await jobModel.create({
      _id: 'apple-books',
      intervalHours: 1,
      lastRunAt: new Date(),
      lastError: 'blocked: HTTP 403 from https://site/y',
    });
    await runOnce({ sources: [source] });
    expect(calls).toBe(0);
  });
});

describe('a blocked source', () => {
  const twoDaysAgo = () => new Date(Date.now() - 48 * 3_600_000);
  const blockedCatalog = (calls: { n: number }): CatalogSource => ({
    kind: 'catalog',
    service: 'viz',
    intervalHours: 168,
    respectRobots: false,
    minDelayMs: 0,
    // eslint-disable-next-line require-yield
    async *list() {
      calls.n += 1;
      throw new BlockedError('HTTP 403 from https://site/x');
    },
  });
  const blockedLookup = (calls: { n: number }, respectRobots = true): LookupSource => ({
    kind: 'lookup',
    service: 'hoopla',
    intervalHours: 1,
    respectRobots,
    minDelayMs: 0,
    perRun: 5,
    async lookup() {
      calls.n += 1;
      throw new BlockedError('HTTP 403 from https://site/y');
    },
  });

  it('a catalog source waits a full interval after a block, as a lookup source does', async () => {
    const catalog = { n: 0 };
    await runOnce({ sources: [blockedCatalog(catalog)] });
    expect(catalog.n).toBe(1);
    await jobModel.updateOne({ _id: 'viz' }, { $set: { lastRunAt: twoDaysAgo() } });
    await runOnce({ sources: [blockedCatalog(catalog)] });
    expect(catalog.n).toBe(1);
  });

  it('pauses after two blocked runs in a row, until pausedAt is cleared', async () => {
    const lookup = { n: 0 };
    const hourAgo = () => new Date(Date.now() - 2 * 3_600_000);
    await runOnce({ sources: [blockedLookup(lookup)] });
    expect(await jobModel.findById('hoopla').lean()).toMatchObject({ blockedRuns: 1 });
    await jobModel.updateOne({ _id: 'hoopla' }, { $set: { lastRunAt: hourAgo() } });
    await runOnce({ sources: [blockedLookup(lookup)] });
    expect(await jobModel.findById('hoopla').lean()).toMatchObject({
      blockedRuns: 2,
      pausedAt: expect.any(Date),
      pausedReason: expect.stringMatching(/403/),
    });
    expect(lookup.n).toBe(2);
    // Paused: not called again, however long it has been.
    await jobModel.updateOne({ _id: 'hoopla' }, { $set: { lastRunAt: new Date(0) } });
    await runOnce({ sources: [blockedLookup(lookup)] });
    expect(lookup.n).toBe(2);
    // The documented command clears it.
    await jobModel.updateOne(
      { _id: 'hoopla' },
      { $unset: { pausedAt: '', pausedReason: '', blockedRuns: '', lastError: '' } }
    );
    await runOnce({ sources: [blockedLookup(lookup)] });
    expect(lookup.n).toBe(3);
  });

  it('never pauses an API source whose quota ran out, though it backs off a full interval', async () => {
    const calls = { n: 0 };
    const api = () => ({ ...blockedLookup(calls, false), intervalHours: 168 });
    await runOnce({ sources: [api()] });
    await jobModel.updateOne({ _id: 'hoopla' }, { $set: { lastRunAt: new Date(0) } });
    await runOnce({ sources: [api()] });
    const job = await jobModel.findById('hoopla').lean();
    expect(job).toMatchObject({ blockedRuns: 2 });
    expect(job?.pausedAt).toBeUndefined();
    // Backed off for a full interval, not retried an hour later.
    await jobModel.updateOne({ _id: 'hoopla' }, { $set: { lastRunAt: twoDaysAgo() } });
    await runOnce({ sources: [api()] });
    expect(calls.n).toBe(2);
  });

  it("doesn't make a run cut off before its first request wait a full interval", async () => {
    const catalog = { n: 0 };
    // Blocked once (a week ago, 7-day source), then cut off before fetching when it came due.
    await jobModel.create({
      _id: 'viz',
      intervalHours: 168,
      blockedRuns: 1,
      cutOff: true,
      lastError: 'viz: not enough of the run left for its listing',
      lastRunAt: new Date(Date.now() - 2 * 24 * 3_600_000),
    });
    await runOnce({ sources: [blockedCatalog(catalog)] });
    // The site saw no request, so the 24-hour retry applies, not another week.
    expect(catalog.n).toBe(1);
  });

  it('keeps the block count through a run cut off before its first request', async () => {
    const catalog = { n: 0 };
    await jobModel.create({ _id: 'viz', intervalHours: 168, blockedRuns: 1, lastError: 'x' });
    await runOnce({
      sources: [{ ...blockedCatalog(catalog), listingMs: 60_000 }],
      budgetMs: 30_000,
    });
    expect(catalog.n).toBe(0);
    expect(await jobModel.findById('viz').lean()).toMatchObject({ blockedRuns: 1 });
  });

  it('clears the block count when a run is cut off after the site answered', async () => {
    const listing: CatalogSource = {
      kind: 'catalog',
      service: 'viz',
      intervalHours: 168,
      respectRobots: false,
      minDelayMs: 0,
      knownTitlesOnly: true,
      async *list() {
        yield { nativeId: '1', url: 'https://viz.example/1', title: 'Nothing' };
      },
    };
    await jobModel.create({ _id: 'viz', intervalHours: 168, blockedRuns: 1, lastError: 'x' });
    await runOnce({ sources: [listing], budgetMs: -1 });
    expect((await jobModel.findById('viz').lean())?.blockedRuns).toBeUndefined();
  });

  it('counts only blocked runs in a row: another failure starts the count over', async () => {
    const calls = { n: 0 };
    await runOnce({ sources: [blockedLookup(calls)] });
    const broken: LookupSource = {
      ...blockedLookup(calls),
      async lookup() {
        throw new PageChangedError('Search response has no hits');
      },
    };
    await jobModel.updateOne({ _id: 'hoopla' }, { $set: { lastRunAt: new Date(0) } });
    await runOnce({ sources: [broken] });
    expect((await jobModel.findById('hoopla').lean())?.blockedRuns).toBeUndefined();
  });
});
