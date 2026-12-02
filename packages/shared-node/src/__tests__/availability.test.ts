import { describe, expect, it } from 'vitest';
import { coverageOf, entryWhenFound, entryWhenMissing } from '../catalog/availability';
import { AvailabilityRecord } from '../model/catalog';

const t0 = new Date('2026-12-01T00:00:00Z');
const t1 = new Date('2026-12-02T00:00:00Z');
const listing = { service: 'dc-universe-infinite' as const, url: 'https://dcui.example/s/1', nativeId: 'abc' };

describe('availability rules', () => {
  it('computes coverage only when both counts are known', () => {
    expect(coverageOf(12, 12)).toBe('full');
    expect(coverageOf(5, 12)).toBe('partial');
    expect(coverageOf(5)).toBe('unknown');
    expect(coverageOf(0, 12)).toBe('partial');
    expect(coverageOf(3, 0)).toBe('unknown');
  });

  it('lists a found entry with the service default terms and keeps its first-seen date', () => {
    const first = entryWhenFound(undefined, listing, t0);
    expect(first).toMatchObject({ status: 'listed', terms: ['subscription'], firstSeenAt: t0, missedChecks: 0 });
    expect(entryWhenFound(first, { ...listing, issuesAvailable: 3, issuesTotal: 10 }, t1)).toMatchObject({
      firstSeenAt: t0,
      lastFoundAt: t1,
      coverage: 'partial'
    });
  });

  it('confirms a 2023 lead on its first sighting', () => {
    const lead = { status: 'unverified', firstSeenAt: t0, missedChecks: 0 } as AvailabilityRecord;
    expect(entryWhenFound(lead, listing, t1)).toMatchObject({ status: 'listed', firstSeenAt: t1 });
  });

  it('removes a listed entry only after two clean misses in a row', () => {
    const listed = entryWhenFound(undefined, listing, t0);
    const once = entryWhenMissing(listed, t1);
    expect(once).toMatchObject({ status: 'listed', missedChecks: 1 });
    expect(entryWhenMissing(once, t1)).toMatchObject({ status: 'removed', missedChecks: 2 });
  });

  it('retires a 2023 lead the first time a clean check misses it', () => {
    const lead = { status: 'unverified', firstSeenAt: t0, missedChecks: 0 } as AvailabilityRecord;
    expect(entryWhenMissing(lead, t1)?.status).toBe('removed');
  });

  it('does nothing for a service with no entry', () => {
    expect(entryWhenMissing(undefined, t1)).toBeUndefined();
  });
});
