/* eslint-disable @typescript-eslint/no-require-imports -- the app must load after setTestEnv() */
import request from 'supertest';
import { Types } from 'mongoose';
import { adminToken, clearDb, contributorToken, setTestEnv, startDb, stopDb } from './db';

setTestEnv();
jest.mock('@justreadcomics/shared-node/dist/s3/s3', () => ({
  ...jest.requireActual('@justreadcomics/shared-node/dist/s3/s3'),
  uploadCover: jest.fn(async (slug: string) => `series/${slug}-test.jpg`)
}));
const { app } = require('../app') as typeof import('../app');
const { volumeModel, reviewItemModel } =
  require('@justreadcomics/shared-node/dist/model/catalog') as typeof import('@justreadcomics/shared-node/dist/model/catalog');

const listed = (url: string) => ({
  status: 'listed',
  terms: ['subscription'],
  coverage: 'partial',
  issuesAvailable: 3,
  issuesTotal: 10,
  url,
  source: 'check',
  firstSeenAt: new Date(),
  lastCheckedAt: new Date('2026-12-01T00:00:00Z'),
  missedChecks: 0
});

const seed = async () => {
  const [saga, batman2011, batman2016, pokemon] = await volumeModel.insertMany([
    {
      title: 'Saga',
      titleKey: 'saga',
      slug: 'saga-2012',
      startYear: 2012,
      publisher: 'Image',
      searchText: 'saga image',
      coverKey: 'series/saga (2012).jpg',
      availability: {}
    },
    {
      title: 'BATMAN',
      titleKey: 'batman',
      slug: 'batman-2011',
      startYear: 2011,
      endYear: 2016,
      publisher: 'DC',
      searchText: 'batman batman 2011 2016 dc',
      availability: {
        'dc-universe-infinite': listed('https://dcui.example/batman-2011'),
        kindle: { ...listed('https://amazon.example/x'), status: 'unverified', source: 'legacy-2023' }
      }
    },
    {
      title: 'BATMAN',
      titleKey: 'batman',
      slug: 'batman-2016',
      startYear: 2016,
      searchText: 'batman batman 2016 dc',
      availability: {}
    },
    {
      title: 'Pokémon Adventures',
      titleKey: 'pokemonadventures',
      slug: 'pokemon-adventures',
      searchText: 'pokemon adventures',
      availability: {}
    },
    {
      title: 'ALL-STAR BATMAN',
      titleKey: 'allstarbatman',
      slug: 'all-star-batman',
      searchText: 'all star batman dc',
      availability: {}
    }
  ]);
  return { saga, batman2011, batman2016, pokemon };
};

beforeAll(startDb);
afterAll(stopDb);
beforeEach(clearDb);

describe('GET /api/volumes', () => {
  it('matches word prefixes, any case or accent, sorted by title then year', async () => {
    await seed();
    const res = await request(app).get('/api/volumes').query({ q: 'BAT' });
    expect(res.status).toBe(200);
    // Titles starting with the query come before ones that only contain it.
    expect(res.body.data.map((v: { slug: string }) => v.slug)).toEqual([
      'batman-2011',
      'batman-2016',
      'all-star-batman'
    ]);
    expect(res.body.data[0].services).toEqual(['dc-universe-infinite']);
    expect((await request(app).get('/api/volumes').query({ q: 'Pokémon adv' })).body.data).toHaveLength(1);
    expect((await request(app).get('/api/volumes').query({ q: 'atman' })).body.data).toHaveLength(0);
  });

  it('pages 24 at a time', async () => {
    await volumeModel.insertMany(
      Array.from({ length: 30 }, (_, i) => ({
        title: `X ${i}`,
        titleKey: `x${String(i).padStart(2, '0')}`,
        slug: `x-${i}`,
        searchText: `x ${i}`,
        availability: {}
      }))
    );
    const first = await request(app).get('/api/volumes').query({ q: 'x' });
    expect(first.body).toMatchObject({ page: 0, hasMore: true });
    expect(first.body.data).toHaveLength(24);
    const second = await request(app).get('/api/volumes').query({ q: 'x', page: 1 });
    expect(second.body).toMatchObject({ page: 1, hasMore: false });
    expect(second.body.data).toHaveLength(6);
  });
});

describe('GET /api/volumes/:id', () => {
  it('shows only confirmed availability, the cover URL, and other volumes of the title', async () => {
    const { batman2011, batman2016, saga } = await seed();
    const res = await request(app).get(`/api/volumes/${batman2011._id}`);
    expect(res.status).toBe(200);
    expect(res.body.availability).toEqual([
      expect.objectContaining({
        service: expect.objectContaining({ slug: 'dc-universe-infinite' }),
        coverage: 'partial',
        issuesAvailable: 3,
        lastCheckedAt: '2026-12-01T00:00:00.000Z'
      })
    ]);
    expect(res.body.otherVolumes.map((v: { id: string }) => v.id)).toEqual([String(batman2016._id)]);
    expect((await request(app).get(`/api/volumes/${saga._id}`)).body.coverUrl).toBe(
      'https://images.example/series/saga%20(2012).jpg'
    );
  });

  it('answers 404 for a malformed or unknown id', async () => {
    expect((await request(app).get('/api/volumes/not-an-id')).status).toBe(404);
    expect((await request(app).get(`/api/volumes/${new Types.ObjectId()}`)).status).toBe(404);
  });
});

describe('POST /api/volumes/:id/report', () => {
  it('queues a reader report and rejects an empty one', async () => {
    const { saga } = await seed();
    expect((await request(app).post(`/api/volumes/${saga._id}/report`).send({})).status).toBe(400);
    expect(
      (await request(app).post(`/api/volumes/${saga._id}/report`).send({ message: 'Also on Hoopla' })).status
    ).toBe(201);
    expect(await reviewItemModel.findOne({ kind: 'user_report' }).lean()).toMatchObject({
      proposed: { message: 'Also on Hoopla' },
      status: 'pending'
    });
  });
});

describe('admin volume routes', () => {
  it('require an admin token', async () => {
    expect((await request(app).post('/api/volumes').send({ title: 'X' })).status).toBe(403);
    expect(
      (await request(app).post('/api/volumes').set('Authorization', contributorToken()).send({ title: 'X' })).status
    ).toBe(403);
  });

  it('create a volume with derived key, slug, and search text, and validate years', async () => {
    const bad = await request(app)
      .post('/api/volumes')
      .set('Authorization', adminToken())
      .send({ title: 'Saga', startYear: 'soon' });
    expect(bad.status).toBe(400);
    const res = await request(app)
      .post('/api/volumes')
      .set('Authorization', adminToken())
      .send({ title: 'Saga', startYear: '2012', publisher: 'Image' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ title: 'Saga', slug: 'saga-2012', startYear: 2012 });
    expect(await volumeModel.findById(res.body.id).lean()).toMatchObject({
      titleKey: 'saga',
      searchText: 'saga image'
    });
  });

  it('edit a volume, re-deriving its slug and clearing emptied fields', async () => {
    const { saga } = await seed();
    const res = await request(app)
      .patch(`/api/volumes/${saga._id}`)
      .set('Authorization', adminToken())
      .send({ title: 'Saga', startYear: 2013, publisher: '' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ slug: 'saga-2013', startYear: 2013 });
    expect((await volumeModel.findById(saga._id).lean())?.publisher).toBeUndefined();
  });

  it('store an uploaded cover key and queue a check', async () => {
    const { saga } = await seed();
    expect((await request(app).put(`/api/volumes/${saga._id}/cover`).set('Authorization', adminToken())).status).toBe(
      400
    );
    const res = await request(app)
      .put(`/api/volumes/${saga._id}/cover`)
      .set('Authorization', adminToken())
      .attach('cover', Buffer.from([0xff, 0xd8, 0xff, 0x00]), 'cover.jpg');
    expect(res.status).toBe(200);
    expect(res.body.coverUrl).toBe('https://images.example/series/saga-2012-test.jpg');
    expect((await request(app).post(`/api/volumes/${saga._id}/check`).set('Authorization', adminToken())).status).toBe(
      202
    );
    expect((await volumeModel.findById(saga._id).lean())?.checkRequestedAt).toBeInstanceOf(Date);
  });
});

describe('input edge cases', () => {
  it('returns nothing for a query with nothing searchable', async () => {
    await seed();
    expect((await request(app).get('/api/volumes').query({ q: '!!' })).body.data).toEqual([]);
  });

  it('rejects titles without a letter or digit, and an emptied title', async () => {
    const { saga } = await seed();
    expect(
      (await request(app).post('/api/volumes').set('Authorization', adminToken()).send({ title: '!!!' })).status
    ).toBe(400);
    expect(
      (await request(app).patch(`/api/volumes/${saga._id}`).set('Authorization', adminToken()).send({ title: '  ' }))
        .status
    ).toBe(400);
  });
});
