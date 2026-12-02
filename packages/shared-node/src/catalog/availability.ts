import { Coverage, getService, ServiceSlug, Terms } from '@justreadcomics/common/dist/catalog';
import { AvailabilityRecord } from '../model/catalog';

/** What a check (or an accepted review item) says a service has for one volume. */
export interface Listing {
  service: ServiceSlug;
  url: string;
  nativeId?: string;
  terms?: Terms[];
  issuesAvailable?: number;
  issuesTotal?: number;
}

/** A clean "not found" this many times in a row marks a listed entry removed. */
export const MISSES_BEFORE_REMOVED = 2;

export const coverageOf = (issuesAvailable?: number, issuesTotal?: number): Coverage =>
  issuesAvailable === undefined || !issuesTotal ? 'unknown' : issuesAvailable >= issuesTotal ? 'full' : 'partial';

/** The entry after a check found the listing. */
export const entryWhenFound = (
  current: AvailabilityRecord | undefined,
  listing: Listing,
  now: Date,
  source: AvailabilityRecord['source'] = 'check'
): AvailabilityRecord => ({
  status: 'listed',
  terms: listing.terms?.length ? listing.terms : [...getService(listing.service).defaultTerms],
  coverage: coverageOf(listing.issuesAvailable, listing.issuesTotal),
  ...(listing.issuesAvailable !== undefined ? { issuesAvailable: listing.issuesAvailable } : {}),
  ...(listing.issuesTotal !== undefined ? { issuesTotal: listing.issuesTotal } : {}),
  url: listing.url,
  ...(listing.nativeId ? { nativeId: listing.nativeId } : {}),
  source,
  firstSeenAt: current?.status === 'listed' ? current.firstSeenAt : now,
  lastCheckedAt: now,
  lastFoundAt: now,
  missedChecks: 0
});

/**
 * The entry after a check ran cleanly and didn't find it. Only clean misses count: a failed check
 * (blocked, timeout, changed page) never touches availability.
 */
export const entryWhenMissing = (
  current: AvailabilityRecord | undefined,
  now: Date
): AvailabilityRecord | undefined => {
  if (!current) return undefined;
  const missedChecks = current.missedChecks + 1;
  const removed = current.status === 'listed' ? missedChecks >= MISSES_BEFORE_REMOVED : current.status === 'removed';
  return {
    ...current,
    status: current.status === 'unverified' ? 'removed' : removed ? 'removed' : 'listed',
    lastCheckedAt: now,
    missedChecks
  };
};
