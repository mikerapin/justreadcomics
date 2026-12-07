import { parseVolumeName, toTitleKey } from '@justreadcomics/common/dist/catalog.js';

import type { CatalogEntry, VolumeRef } from './types.js';

export type MatchResult =
  | {
      volumes: VolumeRef[];
      volume: VolumeRef;
      confident: true;
      reason: 'native-id' | 'title-year' | 'only-volume';
    }
  | {
      volumes?: undefined;
      volume?: VolumeRef;
      confident: false;
      reason: 'ambiguous' | 'year-mismatch' | 'undated-volume' | 'no-title-match' | 'id-conflict';
    };

/** A service's existing links and every volume by title, for matching listings. */
export interface MatchIndex {
  /** One key can name several volumes (duplicate 2023 rows); all of them are matched. */
  byNativeId: Map<string, VolumeRef[]>;
  byUrl: Map<string, VolumeRef[]>;
  byTitleKey: Map<string, VolumeRef[]>;
  /** By `nearKey`, to tell a new series from one JRC holds under a slightly different name. */
  byNearKey: Map<string, VolumeRef[]>;
}

/**
 * A title key that ignores a leading "The" and a trailing issue number (one to three digits),
 * "Digital Comic", or "Infinite Comic". The 2023 catalog has titles like "ANT-MAN: LAST DAYS 1" and
 * drops suffixes some services keep. "Spider-Man 2099" keeps its number.
 */
export const nearKey = (title: string) =>
  toTitleKey(
    title
      .trim()
      .replace(/^the\s+/i, '')
      .replace(/\s+\(?(?:#?\d{1,3}|digital comic|infinite comic|digital)\)?$/i, '')
  );

const push = (map: Map<string, VolumeRef[]>, key: string, volume: VolumeRef) =>
  map.set(key, [...(map.get(key) ?? []), volume]);

export const buildIndex = (
  volumes: VolumeRef[],
  nativeIdFromUrl?: (url: string) => string | undefined
): MatchIndex => {
  const index: MatchIndex = {
    byNativeId: new Map(),
    byUrl: new Map(),
    byTitleKey: new Map(),
    byNearKey: new Map(),
  };
  for (const volume of volumes) {
    push(index.byTitleKey, volume.titleKey, volume);
    push(index.byNearKey, nearKey(volume.title), volume);
    if (volume.current) {
      push(index.byUrl, volume.current.url, volume);
      const id = volume.current.nativeId ?? nativeIdFromUrl?.(volume.current.url);
      if (id) push(index.byNativeId, id, volume);
    }
  }
  return index;
};

/** Adds a volume created mid-run, so later listings with the same title or ID find it. */
export const addToIndex = (index: MatchIndex, volume: VolumeRef, nativeId?: string) => {
  push(index.byTitleKey, volume.titleKey, volume);
  push(index.byNearKey, nearKey(volume.title), volume);
  if (nativeId) push(index.byNativeId, nativeId, volume);
};

/**
 * For a listing that matched no volume confidently: true when no volume with a similar title starts
 * within a year of it, so it's a series JRC lacks rather than one it holds under another name or
 * year. "Avengers (2026)" is new beside Avengers (2023); "Ant-Man: Last Days (2015)" isn't beside
 * "ANT-MAN: LAST DAYS 1 (2015)", and goes to review.
 */
export const isNewVolume = (entry: CatalogEntry, index: MatchIndex) => {
  const parsed = parseVolumeName(entry.title ?? '');
  const startYear = entry.startYear ?? parsed.startYear;
  const similar = index.byNearKey.get(nearKey(parsed.title)) ?? [];
  return similar.every(v => !!startYear && !!v.startYear && Math.abs(v.startYear - startYear) > 1);
};

export const samePublisher = (a?: string, b?: string) =>
  !a || !b || toTitleKey(a) === toTitleKey(b);

/** The service ID a volume's current link carries, if any. */
const linkedId = (volume: VolumeRef, nativeIdFromUrl?: (url: string) => string | undefined) =>
  volume.current ? (volume.current.nativeId ?? nativeIdFromUrl?.(volume.current.url)) : undefined;

/**
 * Matches one listing to volumes. Confident only when the service's own ID or URL already points at
 * volumes, or title and start year agree with exactly one volume from the listing's publisher that
 * isn't linked to a different listing. Anything else is uncertain.
 */
export const matchEntry = (
  entry: CatalogEntry,
  index: MatchIndex,
  nativeIdFromUrl?: (url: string) => string | undefined
): MatchResult => {
  const known = index.byNativeId.get(entry.nativeId) ?? index.byUrl.get(entry.url);
  if (known?.length)
    return { volumes: known, volume: known[0], confident: true, reason: 'native-id' };
  if (!entry.title) return { confident: false, reason: 'no-title-match' };

  const parsed = parseVolumeName(entry.title);
  const startYear = entry.startYear ?? parsed.startYear;
  // VIZ's "Black Cat" isn't Marvel's: a title matches only a volume from the same publisher.
  const candidates = (index.byTitleKey.get(toTitleKey(parsed.title)) ?? []).filter(v =>
    samePublisher(entry.publisher, v.publisher)
  );
  if (!candidates.length) return { confident: false, reason: 'no-title-match' };

  const pick = (volume: VolumeRef, reason: 'title-year' | 'only-volume'): MatchResult => {
    const linked = linkedId(volume, nativeIdFromUrl);
    // The volume already points at another listing on this service: worth a look, not an overwrite.
    if (linked && linked !== entry.nativeId)
      return { volume, confident: false, reason: 'id-conflict' };
    return { volumes: [volume], volume, confident: true, reason };
  };

  if (startYear) {
    const sameYear = candidates.filter(v => v.startYear === startYear);
    if (sameYear.length === 1) return pick(sameYear[0], 'title-year');
    if (sameYear.length > 1) return { volume: sameYear[0], confident: false, reason: 'ambiguous' };
    const only = candidates.length === 1 ? candidates[0] : undefined;
    // The title's only volume has no year (most 2023 DC volumes) and the listing has one: no way to
    // tell if it's the same run. The run links nothing and counts it (`stats.undated`); the volume
    // gets a link once something gives it a year.
    if (only && !only.startYear && !linkedId(only, nativeIdFromUrl))
      return { volume: only, confident: false, reason: 'undated-volume' };
    return { volume: only, confident: false, reason: 'year-mismatch' };
  }
  if (candidates.length === 1 && !candidates[0].startYear)
    return pick(candidates[0], 'only-volume');
  return { volume: candidates[0], confident: false, reason: 'ambiguous' };
};
