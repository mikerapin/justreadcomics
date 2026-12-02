import {
  parseVolumeName,
  toSlug,
  toTitleKey,
  visibleAvailability,
} from '@justreadcomics/common/dist/catalog.js';
import { Types } from 'mongoose';
import { describe, expect, it } from 'vitest';

import { coverKeyFromUrl, migrateSeries } from '../migrate.js';

describe('catalog name helpers', () => {
  it.each([
    [
      'Amazing Spider-Man (1999 - 2013)',
      { title: 'Amazing Spider-Man', startYear: 1999, endYear: 2013 },
    ],
    ['BATMAN (2011-2016)', { title: 'BATMAN', startYear: 2011, endYear: 2016 }],
    ['BATMAN (2016-)', { title: 'BATMAN', startYear: 2016 }],
    [
      'Saga of the Squadron Supreme (2006)',
      { title: 'Saga of the Squadron Supreme', startYear: 2006 },
    ],
    ['Saga', { title: 'Saga' }],
    ['Spider-Man (Fly) Effect', { title: 'Spider-Man (Fly) Effect' }],
  ])('parses %s', (name, expected) => {
    expect(parseVolumeName(name)).toEqual(expected);
  });

  it('gives every spelling of a title the same key', () => {
    expect(toTitleKey('Batman & Robin')).toBe(toTitleKey('BATMAN AND ROBIN'));
    expect(toTitleKey('AdventureMan')).toBe(toTitleKey('Adventureman'));
  });

  it('builds URL-safe slugs', () => {
    expect(toSlug('Batman/Superman: World’s Finest?', 2022)).toBe(
      'batman-superman-world-s-finest-2022'
    );
  });
});

describe('migrateSeries', () => {
  const at = new Date('2026-12-02T00:00:00Z');
  const base = { _id: new Types.ObjectId(), seriesName: 'INFINITE FRONTIER' };

  it('maps legacy `id` links: DC to a hidden lead, Marvel to a publisher page', () => {
    const counts = {};
    const volume = migrateSeries(
      {
        ...base,
        services: [
          {
            id: '65314bb94223c7aefc0027ce',
            seriesServiceUrl: 'https://www.dcuniverseinfinite.com/comics/series/x/abc',
            lastScan: '2023-10-21T00:00:00.000Z',
          },
          {
            id: '65314ab18afab97567984de1',
            seriesServiceUrl: 'https://www.marvel.com/comics/series/454/x',
          },
          { id: '652ea8fd905191bc5f8c34bd' },
        ],
      },
      at,
      counts
    );
    const dc = (volume.availability as Record<string, { status: string; lastFoundAt: Date }>)[
      'dc-universe-infinite'
    ];
    expect(dc.status).toBe('unverified');
    expect(dc.lastFoundAt).toEqual(new Date('2023-10-21T00:00:00.000Z'));
    expect(volume.publisherPage).toEqual({
      url: 'https://www.marvel.com/comics/series/454/x',
      nativeId: '454',
    });
    expect(counts).toMatchObject({
      'links.total': 3,
      'links.dropped.noUrl': 1,
      'links.shape.id': 3,
    });
    expect(visibleAvailability(volume as never)).toEqual([]);
  });

  it('reads the two links stored with `_id`', () => {
    const volume = migrateSeries(
      {
        ...base,
        services: [
          {
            _id: new Types.ObjectId('652ea8fd905191bc5f8c34bd'),
            seriesServiceUrl: 'https://amazon.com/x',
          },
        ],
      },
      at,
      {}
    );
    expect(Object.keys(volume.availability as object)).toEqual(['kindle']);
  });

  it('counts a second link to the same service as dropped, not migrated', () => {
    const counts: Record<string, number> = {};
    const dc = '65314bb94223c7aefc0027ce';
    const volume = migrateSeries(
      {
        ...base,
        services: [
          { id: dc, seriesServiceUrl: 'https://dcui.example/a' },
          { id: dc, seriesServiceUrl: 'https://dcui.example/b' },
          {
            id: '65314ab18afab97567984de1',
            seriesServiceUrl: 'https://www.marvel.com/comics/series/1/x',
          },
          {
            id: '653afb1e23027c9826267cb8',
            seriesServiceUrl: 'https://imagecomics.com/comics/series/x',
          },
        ],
      },
      at,
      counts
    );
    expect(
      (volume.availability as Record<string, { url: string }>)['dc-universe-infinite'].url
    ).toBe('https://dcui.example/a');
    expect(counts).toMatchObject({
      'links.dropped.duplicate': 2,
      'links.unverified.dc-universe-infinite': 1,
      'links.toPublisherPage': 1,
    });
  });

  it('folds accents in search text', () => {
    expect(
      migrateSeries({ ...base, seriesName: 'Pokémon Adventures (2009)' }, at, {}).searchText
    ).toContain('pokemon');
  });

  it('keeps covers as keys under any of the old hosts', () => {
    expect(coverKeyFromUrl('https://justreadcomics.s3.amazonaws.com/series/a%20b(2023).jpg')).toBe(
      'series/a b(2023).jpg'
    );
    expect(coverKeyFromUrl('https://www.justreadcomics.com/series/x.jpg')).toBe('series/x.jpg');
    expect(coverKeyFromUrl('https://elsewhere.example/x.jpg')).toBeUndefined();
  });
});
