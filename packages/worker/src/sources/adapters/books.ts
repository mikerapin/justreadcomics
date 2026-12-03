import { parseVolumeName, toTitleKey } from '@justreadcomics/common/dist/catalog.js';

import type { CatalogEntry, VolumeRef } from '../types.js';

// Storefronts list single issues and collections, named like "Batman (2011-2016) #1" or
// "Saga Vol. 1: ...". These helpers decide which store items belong to a volume.

/**
 * "Batman (2011-2016) #12" -> { title: 'Batman', startYear: 2011, issue: 12 }. `title` keeps a
 * subtitle ("Batman: Year One"); `shortTitle` drops it, for stores that append one to every issue.
 */
export const parseStoreTitle = (name: string) => {
  const issue = name.match(/#\s*(\d+)/)?.[1];
  const base = name
    .replace(/\s*#\s*\d+.*$/, '')
    .replace(/\s*,?\s*\b(vol\.?|volume)\s*\d+.*$/i, '')
    .trim();
  const parsed = parseVolumeName(base);
  return {
    ...parsed,
    shortTitle: parsed.title.replace(/\s*:.*$/, ''),
    issue: issue ? Number(issue) : undefined,
  };
};

/**
 * Items whose title is this volume's title; when both sides name a start year they must agree.
 * Confident when the store names our start year, or we have none and the store names at most one.
 * Undated items count only when nothing dated confirms the volume: a store's undated "Gambit Vol. 1"
 * can't say which Gambit it is. A match only after dropping a subtitle is never confident.
 */
export const itemsForVolume = <T>(items: T[], nameOf: (item: T) => string, volume: VolumeRef) => {
  const parsed = items.map(item => ({ item, name: parseStoreTitle(nameOf(item)) }));
  const yearAgrees = ({ name }: (typeof parsed)[number]) =>
    !name.startYear || !volume.startYear || name.startYear === volume.startYear;
  const titled = (key: 'title' | 'shortTitle') =>
    parsed.filter(p => toTitleKey(p.name[key]) === volume.titleKey && yearAgrees(p));
  const full = titled('title');
  if (!full.length) return { matched: titled('shortTitle').map(p => p.item), confident: false };
  const dated = full.filter(p => p.name.startYear);
  if (volume.startYear)
    return dated.length
      ? { matched: dated.map(p => p.item), confident: true }
      : { matched: full.map(p => p.item), confident: false };
  const years = new Set(dated.map(p => p.name.startYear));
  return { matched: full.map(p => p.item), confident: years.size <= 1 };
};

export const countIssues = (names: string[]) =>
  new Set(names.map(n => parseStoreTitle(n).issue).filter(Boolean)).size;

export const storeEntry = (
  entry: Omit<CatalogEntry, 'issuesAvailable'>,
  names: string[]
): CatalogEntry => {
  const issues = countIssues(names);
  return { ...entry, ...(issues ? { issuesAvailable: issues } : {}) };
};
