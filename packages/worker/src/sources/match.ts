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
      reason: 'ambiguous' | 'year-mismatch' | 'no-title-match' | 'id-conflict';
    };

/** A service's existing links and every volume by title, for matching listings. */
export interface MatchIndex {
  /** One key can name several volumes (duplicate 2023 rows); all of them are matched. */
  byNativeId: Map<string, VolumeRef[]>;
  byUrl: Map<string, VolumeRef[]>;
  byTitleKey: Map<string, VolumeRef[]>;
}

const push = (map: Map<string, VolumeRef[]>, key: string, volume: VolumeRef) =>
  map.set(key, [...(map.get(key) ?? []), volume]);

export const buildIndex = (
  volumes: VolumeRef[],
  nativeIdFromUrl?: (url: string) => string | undefined
): MatchIndex => {
  const index: MatchIndex = { byNativeId: new Map(), byUrl: new Map(), byTitleKey: new Map() };
  for (const volume of volumes) {
    push(index.byTitleKey, volume.titleKey, volume);
    if (volume.current) {
      push(index.byUrl, volume.current.url, volume);
      const id = volume.current.nativeId ?? nativeIdFromUrl?.(volume.current.url);
      if (id) push(index.byNativeId, id, volume);
    }
  }
  return index;
};

/** The service ID a volume's current link carries, if any. */
const linkedId = (volume: VolumeRef, nativeIdFromUrl?: (url: string) => string | undefined) =>
  volume.current ? (volume.current.nativeId ?? nativeIdFromUrl?.(volume.current.url)) : undefined;

/**
 * Matches one listing to volumes. Confident only when the service's own ID or URL already points at
 * volumes, or title and start year agree with exactly one volume that isn't linked to a different
 * listing. Anything else goes to review.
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
  const candidates = index.byTitleKey.get(toTitleKey(parsed.title)) ?? [];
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
    // A one-volume title with no year on our side is still a fair guess, but worth a look.
    return {
      volume: candidates.length === 1 ? candidates[0] : undefined,
      confident: false,
      reason: 'year-mismatch',
    };
  }
  if (candidates.length === 1 && !candidates[0].startYear)
    return pick(candidates[0], 'only-volume');
  return { volume: candidates[0], confident: false, reason: 'ambiguous' };
};
