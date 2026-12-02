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
 * Items whose title is this volume's title. When both sides name a start year they must agree.
 * Confident when the store names our start year (or neither side has one) and the full title
 * matched; a match only after dropping a subtitle is never confident.
 */
export const itemsForVolume = <T>(items: T[], nameOf: (item: T) => string, volume: VolumeRef) => {
  const matched: T[] = [];
  let yearConfirmed = false;
  let subtitleDropped = false;
  for (const item of items) {
    const parsed = parseStoreTitle(nameOf(item));
    const full = toTitleKey(parsed.title) === volume.titleKey;
    if (!full && toTitleKey(parsed.shortTitle) !== volume.titleKey) continue;
    if (parsed.startYear && volume.startYear && parsed.startYear !== volume.startYear) continue;
    if (parsed.startYear && parsed.startYear === volume.startYear) yearConfirmed = true;
    if (!full) subtitleDropped = true;
    matched.push(item);
  }
  const confident = matched.length > 0 && !subtitleDropped && (yearConfirmed || !volume.startYear);
  return { matched, confident };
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
