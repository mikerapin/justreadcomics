/* eslint-disable @typescript-eslint/no-require-imports -- the app must load after setTestEnv() */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import request from 'supertest';
import { Types } from 'mongoose';
import { clearDb, setTestEnv, startDb, stopDb } from './db';

setTestEnv();
const TOKEN = 'failure-review-token';
process.env.FAILURE_LOG_TOKEN_SHA256 = createHash('sha256').update(TOKEN).digest('hex');
process.env.CHECK_ARTIFACTS_DIR = mkdtempSync(join(tmpdir(), 'jrc-ops-'));
const { app } = require('../app') as typeof import('../app');
const { checkModel } =
  require('@justreadcomics/shared-node/dist/model/catalog') as typeof import('@justreadcomics/shared-node/dist/model/catalog');

const auth = `Bearer ${TOKEN}`;
const daysAgo = (d: number) => new Date(Date.now() - d * 24 * 3_600_000);

beforeAll(startDb);
afterAll(stopDb);
beforeEach(clearDb);

const seed = async () => {
  const pageId = new Types.ObjectId();
  const key = `checks/2026-12-02/${pageId}.html.gz`;
  mkdirSync(join(process.env.CHECK_ARTIFACTS_DIR as string, 'checks/2026-12-02'), { recursive: true });
  writeFileSync(join(process.env.CHECK_ARTIFACTS_DIR as string, key), gzipSync('<html><body>Moved</body></html>'));
  await checkModel.insertMany([
    ...Array.from({ length: 9 }, () => ({
      at: daysAgo(1),
      service: 'apple-books',
      step: 'extract',
      outcome: 'not_found'
    })),
    {
      _id: pageId,
      at: daysAgo(1),
      service: 'apple-books',
      step: 'extract',
      outcome: 'failed',
      failureType: 'page_changed',
      signature: 'sig-a',
      message: 'no results array',
      artifacts: { html: key }
    },
    ...Array.from({ length: 4 }, () => ({
      at: daysAgo(9),
      service: 'dc-universe-infinite',
      step: 'fetch',
      outcome: 'failed',
      failureType: 'blocked',
      signature: 'sig-b',
      message: 'HTTP 403'
    })),
    { at: daysAgo(9), service: 'dc-universe-infinite', step: 'extract', outcome: 'found' },
    { at: daysAgo(1), service: 'apple-books', step: 'extract', outcome: 'skipped', message: 'capped' }
  ]);
  return { pageId };
};

describe('failure log access', () => {
  it('needs the review token', async () => {
    expect((await request(app).get('/api/ops/failure-log/summary')).status).toBe(401);
    expect((await request(app).get('/api/ops/failure-log/summary').set('Authorization', 'Bearer wrong')).status).toBe(
      401
    );
    expect((await request(app).get('/api/ops/failure-log/summary').set('Authorization', auth)).status).toBe(200);
  });
});

describe('summary', () => {
  it('reports weekly success rates per source and the top signatures', async () => {
    await seed();
    const res = await request(app).get('/api/ops/failure-log/summary').set('Authorization', auth);
    const apple = res.body.services.find((s: { service: string }) => s.service === 'apple-books');
    expect(apple.weeks[0]).toEqual({ weeksAgo: 0, attempts: 10, failures: 1, skipped: 1, successRate: 0.9 });
    expect(apple.weeks).toHaveLength(4);
    expect(apple.failuresByType).toEqual({ page_changed: 1 });
    const dc = res.body.services.find((s: { service: string }) => s.service === 'dc-universe-infinite');
    expect(dc.weeks[0]).toEqual({ weeksAgo: 0, attempts: 0, failures: 0, skipped: 0, successRate: null });
    expect(dc.weeks[1]).toEqual({ weeksAgo: 1, attempts: 5, failures: 4, skipped: 0, successRate: 0.2 });
    // Only this period's failures make the signature list.
    expect(res.body.signatures).toEqual([
      expect.objectContaining({ signature: 'sig-a', count: 1, failureType: 'page_changed', checksWithSavedPage: 1 })
    ]);
  });
});

describe('failures and saved pages', () => {
  it('lists failures by signature and serves the saved HTML as text', async () => {
    const { pageId } = await seed();
    const failures = await request(app)
      .get('/api/ops/failure-log/failures')
      .query({ signature: 'sig-a' })
      .set('Authorization', auth);
    expect(failures.body.data).toEqual([
      expect.objectContaining({ id: String(pageId), artifacts: { html: true, screenshot: false } })
    ]);
    const page = await request(app).get(`/api/ops/failure-log/artifacts/${pageId}/html`).set('Authorization', auth);
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toMatch(/text\/plain/);
    expect(page.text).toBe('<html><body>Moved</body></html>');
    expect(
      (await request(app).get(`/api/ops/failure-log/artifacts/${pageId}/screenshot`).set('Authorization', auth)).status
    ).toBe(404);
  });

  it('answers 404 for a saved page that has expired', async () => {
    const check = await checkModel.create({
      service: 'x',
      step: 'fetch',
      outcome: 'failed',
      artifacts: { html: 'checks/2026-10-01/gone.html.gz' }
    });
    expect(
      (await request(app).get(`/api/ops/failure-log/artifacts/${check._id}/html`).set('Authorization', auth)).status
    ).toBe(404);
  });

  it('refuses artifact keys outside checks/', async () => {
    const check = await checkModel.create({
      service: 'x',
      step: 'fetch',
      outcome: 'failed',
      artifacts: { html: 'checks/../../etc/passwd' }
    });
    expect(
      (await request(app).get(`/api/ops/failure-log/artifacts/${check._id}/html`).set('Authorization', auth)).status
    ).toBe(500); // a bad key comes from the database: a logged server bug, not the caller's fault
  });
});

describe('catalog success rates', () => {
  it('count runs, not the thousands of per-series rows a run writes', async () => {
    await checkModel.insertMany([
      ...Array.from({ length: 2000 }, () => ({
        at: daysAgo(1),
        service: 'dc-universe-infinite',
        step: 'match',
        outcome: 'found'
      })),
      ...Array.from({ length: 3 }, () => ({
        at: daysAgo(1),
        service: 'dc-universe-infinite',
        step: 'fetch',
        outcome: 'found',
        message: 'listed 2000'
      })),
      {
        at: daysAgo(1),
        service: 'dc-universe-infinite',
        step: 'extract',
        outcome: 'failed',
        failureType: 'page_changed',
        signature: 's'
      }
    ]);
    const res = await request(app).get('/api/ops/failure-log/summary').set('Authorization', auth);
    expect(res.body.services[0].weeks[0]).toEqual({
      weeksAgo: 0,
      attempts: 4,
      failures: 1,
      skipped: 0,
      successRate: 0.75
    });
  });
});

describe('what the success rate leaves out', () => {
  it('lists wrong matches but keeps them out of the rate, and shows sources with no checks', async () => {
    const { jobModel } =
      require('@justreadcomics/shared-node/dist/model/catalog') as typeof import('@justreadcomics/shared-node/dist/model/catalog');
    await jobModel.create({ _id: 'google-play-books', intervalHours: 1, lastError: 'all 50 checks failed' });
    await checkModel.insertMany([
      { at: daysAgo(1), service: 'dc-universe-infinite', step: 'fetch', outcome: 'found' },
      ...Array.from({ length: 3 }, () => ({
        at: daysAgo(1),
        service: 'dc-universe-infinite',
        step: 'match',
        outcome: 'failed',
        failureType: 'wrong_match',
        signature: 'wm'
      }))
    ]);
    const res = await request(app).get('/api/ops/failure-log/summary').set('Authorization', auth);
    const dc = res.body.services.find((s: { service: string }) => s.service === 'dc-universe-infinite');
    expect(dc.weeks[0]).toMatchObject({ attempts: 1, successRate: 1 });
    expect(dc.failuresByType).toEqual({ wrong_match: 3 });
    const google = res.body.services.find((s: { service: string }) => s.service === 'google-play-books');
    expect(google).toMatchObject({
      lastError: 'all 50 checks failed',
      weeks: expect.arrayContaining([expect.objectContaining({ attempts: 0, successRate: null })])
    });
  });
});
