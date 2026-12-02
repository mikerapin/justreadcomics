/* eslint-disable @typescript-eslint/no-require-imports -- the app must load after setTestEnv() */
import request from 'supertest';
import { adminToken, clearDb, setTestEnv, startDb, stopDb } from './db';

setTestEnv();
const { app } = require('../app') as typeof import('../app');
const { volumeModel, reviewItemModel, checkModel } =
  require('@justreadcomics/shared-node/dist/model/catalog') as typeof import('@justreadcomics/shared-node/dist/model/catalog');

const listing = {
  service: 'dc-universe-infinite',
  url: 'https://dcui.example/saga',
  nativeId: 'abc',
  issuesAvailable: 5,
  issuesTotal: 5
};

const seed = async () => {
  const volume = await volumeModel.create({
    title: 'Saga',
    titleKey: 'saga',
    slug: 'saga',
    searchText: 'saga',
    availability: {}
  });
  const check = await checkModel.create({
    service: 'dc-universe-infinite',
    volumeId: volume._id,
    url: listing.url,
    step: 'match',
    outcome: 'found',
    codeVersion: 'abc123',
    artifacts: { html: 'checks/x.html.gz' }
  });
  const item = await reviewItemModel.create({
    kind: 'new_match',
    service: 'dc-universe-infinite',
    volumeId: volume._id,
    checkId: check._id,
    proposed: { listing, foundTitle: 'Saga', distance: 0.3 }
  });
  return { volume, item };
};

beforeAll(startDb);
afterAll(stopDb);
beforeEach(clearDb);

describe('review queue', () => {
  it('is admin only', async () => {
    expect((await request(app).get('/api/review')).status).toBe(403);
  });

  it('lists pending items with their volume', async () => {
    const { volume } = await seed();
    const res = await request(app).get('/api/review').set('Authorization', adminToken());
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([
      expect.objectContaining({ kind: 'new_match', volume: expect.objectContaining({ id: String(volume._id) }) })
    ]);
  });

  it('applies an accepted match as a listed entry, once', async () => {
    const { volume, item } = await seed();
    const accept = () => request(app).post(`/api/review/${item._id}/accept`).set('Authorization', adminToken());
    expect((await accept()).status).toBe(200);
    expect((await accept()).status).toBe(409);
    const stored = await volumeModel.findById(volume._id).lean();
    expect(stored?.availability['dc-universe-infinite']).toMatchObject({
      status: 'listed',
      source: 'review',
      coverage: 'full',
      terms: ['subscription']
    });
    expect(await reviewItemModel.findById(item._id).lean()).toMatchObject({
      status: 'accepted',
      reviewedBy: 'admin@example.com'
    });
  });

  it('logs a rejected match as a wrong-match failure that keeps the original page', async () => {
    const { item } = await seed();
    expect(
      (await request(app).post(`/api/review/${item._id}/reject`).set('Authorization', adminToken()).send({})).status
    ).toBe(400);
    const res = await request(app)
      .post(`/api/review/${item._id}/reject`)
      .set('Authorization', adminToken())
      .send({ reason: 'Different volume' });
    expect(res.status).toBe(200);
    expect(await checkModel.findOne({ failureType: 'wrong_match' }).lean()).toMatchObject({
      outcome: 'failed',
      message: 'Different volume',
      codeVersion: 'abc123',
      artifacts: { html: 'checks/x.html.gz' }
    });
  });
});

describe('review races', () => {
  it('lets only one of two simultaneous decisions through', async () => {
    const { item } = await seed();
    const [a, b] = await Promise.all([
      request(app).post(`/api/review/${item._id}/accept`).set('Authorization', adminToken()),
      request(app).post(`/api/review/${item._id}/reject`).set('Authorization', adminToken()).send({ reason: 'no' })
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
  });

  it('puts an item back in the queue when applying it fails', async () => {
    const { item, volume } = await seed();
    await volumeModel.deleteOne({ _id: volume._id });
    expect((await request(app).post(`/api/review/${item._id}/accept`).set('Authorization', adminToken())).status).toBe(
      404
    );
    expect((await reviewItemModel.findById(item._id).lean())?.status).toBe('pending');
  });
});

describe('applying listings', () => {
  it('creates a series for a listing that matched none, then lists it', async () => {
    const item = await reviewItemModel.create({
      kind: 'new_match',
      service: 'dc-universe-infinite',
      proposed: {
        nativeId: 'new-1',
        reason: 'no-title-match',
        listing: {
          service: 'dc-universe-infinite',
          url: 'https://dcui.example/mystery',
          title: 'mystery title (2020)',
          publisher: 'DC'
        }
      }
    });
    expect((await request(app).post(`/api/review/${item._id}/accept`).set('Authorization', adminToken())).status).toBe(
      200
    );
    const created = await volumeModel.findOne({ titleKey: 'mysterytitle' }).lean();
    expect(created).toMatchObject({ title: 'mystery title', startYear: 2020, publisher: 'DC' });
    expect(created?.availability['dc-universe-infinite']?.status).toBe('listed');
  });

  it('refuses a listing whose URL is not a web link, and keeps the item pending', async () => {
    const { item } = await seed();
    await reviewItemModel.updateOne({ _id: item._id }, { $set: { 'proposed.listing.url': 'javascript:alert(1)' } });
    const res = await request(app).post(`/api/review/${item._id}/accept`).set('Authorization', adminToken());
    expect(res.status).toBe(422);
    expect((await reviewItemModel.findById(item._id).lean())?.status).toBe('pending');
  });
});

describe('/health/jobs', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { jobModel } =
    require('@justreadcomics/shared-node/dist/model/catalog') as typeof import('@justreadcomics/shared-node/dist/model/catalog');
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);

  it('is unhealthy before the worker has ever run', async () => {
    expect((await request(app).get('/health/jobs')).status).toBe(503);
  });

  it('is healthy with a recent run and fresh sources, and never shows error text', async () => {
    await jobModel.create([
      { _id: 'worker-run', lastSuccessAt: hoursAgo(0.5) },
      { _id: 'apple-books', intervalHours: 1, lastSuccessAt: hoursAgo(1) },
      {
        _id: 'dc-universe-infinite',
        intervalHours: 168,
        lastSuccessAt: hoursAgo(30),
        lastError: 'HTTP 500 from https://x?key=secret'
      }
    ]);
    const res = await request(app).get('/health/jobs');
    expect(res.status).toBe(503); // DC has been failing for over a day
    expect(JSON.stringify(res.body)).not.toContain('secret');
    await jobModel.updateOne({ _id: 'dc-universe-infinite' }, { $unset: { lastError: '' } });
    expect((await request(app).get('/health/jobs')).status).toBe(200);
  });
});
