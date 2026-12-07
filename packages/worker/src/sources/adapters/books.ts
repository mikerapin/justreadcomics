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
 * Confident when the store names our start year, or we have none, no matching item is dated, and
 * the store names each item's publisher as ours (`publisherOf`; Apple has no such field).
 * Undated items count only when nothing dated confirms the volume: a store's undated "Gambit Vol. 1"
 * can't say which Gambit it is. A match only after dropping a subtitle is never confident.
 */
export const itemsForVolume = <T>(
  items: T[],
  nameOf: (item: T) => string,
  volume: VolumeRef,
  publisherOf?: (item: T) => string | undefined
) => {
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
  // No year of ours: a dated item belongs to some series we can't identify (any publisher's), so
  // the answer is unsure. With only undated items, the title alone doesn't say whose "Monster" it
  // is: sure only when the store names a publisher and every item's is this volume's.
  const publisherAgrees = (item: T) => {
    const theirs = publisherKey(publisherOf?.(item));
    return !!theirs && theirs === publisherKey(volume.publisher);
  };
  return {
    matched: full.map(p => p.item),
    confident: dated.length === 0 && !!publisherOf && full.every(p => publisherAgrees(p.item)),
  };
};

const CORPORATE = new Set([
  'comics',
  'media',
  'llc',
  'inc',
  'publishing',
  'entertainment',
  'co',
  'ltd',
  'books',
  'studios',
  'usa',
  'press',
  'group',
]);

/** "VIZ Media LLC" and "VIZ Media" are both "viz"; "Mad Cave Studios" stays whole, not "dc" inside it. */
const publisherKey = (name?: string) => {
  const words = (name ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  while (words.length > 1 && CORPORATE.has(words[words.length - 1])) words.pop();
  return words.join(' ');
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
