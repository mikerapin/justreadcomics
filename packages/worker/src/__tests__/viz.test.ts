import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { seriesFromList, viz } from '../sources/adapters/viz.js';
import { PageChangedError, type SourceContext } from '../sources/types.js';

// A real page: Shonen Jump's vault list as served on 2026-12-03, cut to four series.
const html = readFileSync(
  join(import.meta.dirname, 'fixtures', 'viz-shonenjump-series.html'),
  'utf8'
);

describe('VIZ series lists', () => {
  it('reads each series: slug, name, link, publisher, subscription terms', () => {
    const series = seriesFromList(html);
    expect(series).toHaveLength(4);
    expect(series[0]).toEqual({
      nativeId: 'seraph-of-the-end',
      url: 'https://www.viz.com/shonenjump/chapters/seraph-of-the-end',
      title: 'Seraph of the End',
      publisher: 'VIZ Media',
      terms: ['subscription'],
    });
  });

  it('decodes entities in names', () => {
    expect(seriesFromList(html).at(-1)?.title).toBe(
      'JoJo’s Bizarre Adventure: Part 7--Steel Ball Run'
    );
  });

  it('fails a list far shorter than the vault instead of retiring the rest', async () => {
    const ctx = {
      fetchPage: async (url: string) => ({
        url,
        status: 200,
        body: html,
        contentType: 'text/html',
      }),
    } as unknown as SourceContext;
    const listing = async () => {
      for await (const entry of viz('https://viz.example').list(ctx)) void entry;
    };
    await expect(listing()).rejects.toThrow(PageChangedError);
  });
});
