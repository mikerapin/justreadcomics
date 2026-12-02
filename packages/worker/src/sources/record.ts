import type { ServiceSlug } from '@justreadcomics/common/dist/catalog.js';
import {
  entryWhenFound,
  entryWhenMissing,
} from '@justreadcomics/shared-node/dist/catalog/availability.js';
import {
  checkModel,
  reviewItemModel,
  volumeModel,
} from '@justreadcomics/shared-node/dist/model/catalog.js';
import type {
  AvailabilityRecord,
  CheckRecord,
} from '@justreadcomics/shared-node/dist/model/catalog.js';
import { logWarn } from '@justreadcomics/shared-node/dist/util/logger.js';
import { Types } from 'mongoose';

import { saveArtifacts } from './artifacts.js';
import { failureTypeOf, signatureOf } from './classify.js';
import type { MatchResult } from './match.js';
import type { CatalogEntry, LastPage, VolumeRef } from './types.js';

// Every check writes one row to `checks`, the failure log and the source of success rates.
// Availability changes only through entryWhenFound / entryWhenMissing, and only after a clean check.
// The check row goes first: if the availability write then fails, the log still says what ran.

export interface RunState {
  codeVersion: string;
  /** Artifacts saved per failure signature this run; capped so one broken page doesn't flood storage. */
  savedPerSignature: Map<string, number>;
}

export const ARTIFACTS_PER_SIGNATURE = 3;

const sameListing = (a: AvailabilityRecord | undefined, b: AvailabilityRecord) =>
  !!a &&
  a.status === b.status &&
  a.url === b.url &&
  a.coverage === b.coverage &&
  a.issuesAvailable === b.issuesAvailable &&
  a.issuesTotal === b.issuesTotal &&
  a.terms.join() === b.terms.join();

/**
 * Writes the entry only if it's still the one the run read: an admin accepting a review item
 * mid-run wins over the run's stale copy.
 */
const writeEntry = async (volume: VolumeRef, service: ServiceSlug, entry: AvailabilityRecord) => {
  const path = `availability.${service}`;
  const unchanged = volume.current
    ? {
        [`${path}.status`]: volume.current.status,
        [`${path}.url`]: volume.current.url,
        [`${path}.lastCheckedAt`]: volume.current.lastCheckedAt ?? { $exists: false },
      }
    : { [path]: { $exists: false } };
  const res = await volumeModel.updateOne(
    { _id: volume.id, ...unchanged },
    { $set: { [path]: entry } },
    { runValidators: true }
  );
  if (!res.matchedCount)
    logWarn({ volumeId: volume.id, service }, 'entry changed during the run; left as is');
  else volume.current = entry;
};

// `step` is 'extract' for a lookup's own check and 'match' for a catalog run's per-series result:
// the catalog run itself is one check (recordListed), so success rates count runs, not series.
export const recordFound = async (
  run: RunState,
  service: ServiceSlug,
  volume: VolumeRef,
  entry: CatalogEntry,
  ms: number,
  step: CheckRecord['step'] = 'extract'
) => {
  const next = entryWhenFound(volume.current, { service, ...entry }, new Date());
  await checkModel.create({
    service,
    volumeId: volume.id,
    url: entry.url,
    step,
    outcome: 'found',
    durationMs: ms,
    codeVersion: run.codeVersion,
    ...(sameListing(volume.current, next)
      ? {}
      : { change: { before: volume.current ?? null, after: next } }),
  });
  await writeEntry(volume, service, next);
};

/** A clean check that didn't find the volume. Counts toward removal only if there's an entry. */
export const recordMissing = async (
  run: RunState,
  service: ServiceSlug,
  volume: VolumeRef,
  url: string | undefined,
  ms: number,
  step: CheckRecord['step'] = 'extract'
) => {
  const next = entryWhenMissing(volume.current, new Date());
  await checkModel.create({
    service,
    volumeId: volume.id,
    url,
    step,
    outcome: 'not_found',
    durationMs: ms,
    codeVersion: run.codeVersion,
    ...(next && next.status !== volume.current?.status
      ? { change: { before: volume.current, after: next } }
      : {}),
  });
  if (next) await writeEntry(volume, service, next);
};

/** A catalog listing that completed cleanly: one success for the source's success rate. */
export const recordListed = (run: RunState, service: ServiceSlug, listed: number, ms: number) =>
  checkModel.create({
    service,
    step: 'fetch',
    outcome: 'found',
    message: `listed ${listed}`,
    durationMs: ms,
    codeVersion: run.codeVersion,
  });

/** A check that couldn't answer (a capped result list): logged, availability untouched. */
export const recordInconclusive = (
  run: RunState,
  service: ServiceSlug,
  volume: VolumeRef,
  url: string | undefined,
  reason: string,
  ms: number
) =>
  checkModel.create({
    service,
    volumeId: volume.id,
    url,
    step: 'extract',
    outcome: 'skipped',
    message: reason,
    durationMs: ms,
    codeVersion: run.codeVersion,
  });

export const recordFailure = async (
  run: RunState,
  failure: {
    service: ServiceSlug;
    step: CheckRecord['step'];
    err: unknown;
    volumeId?: string;
    url?: string;
    page?: LastPage;
    ms?: number;
  }
) => {
  const failureType = failureTypeOf(failure.err);
  const message = (
    String((failure.err as Error)?.message ?? failure.err) ||
    (failure.err as Error)?.name ||
    'unknown error'
  ).slice(0, 1_000);
  const signature = signatureOf(failure.service, failure.step, failureType, message);
  const checkId = new Types.ObjectId();
  const saved = run.savedPerSignature.get(signature) ?? 0;
  let artifacts: CheckRecord['artifacts'];
  if (saved < ARTIFACTS_PER_SIGNATURE) {
    artifacts = await saveArtifacts(String(checkId), failure.page).catch(err => {
      logWarn({ err, signature }, 'saving check artifacts failed');
      return undefined;
    });
    if (artifacts) run.savedPerSignature.set(signature, saved + 1);
  }
  await checkModel.create({
    _id: checkId,
    service: failure.service,
    volumeId: failure.volumeId,
    url: failure.url ?? failure.page?.url,
    step: failure.step,
    outcome: 'failed',
    failureType,
    signature,
    message,
    durationMs: failure.ms,
    codeVersion: run.codeVersion,
    artifacts,
  });
  return failureType;
};

/** A decided proposal (accepted or rejected) isn't proposed again for this long. */
const DECISION_MEMORY_MS = 90 * 24 * 3_600_000;

/**
 * An uncertain match: logs the check and queues it for Mike instead of applying it. `reviewKey`
 * identifies the proposal across runs. Pass `page` only when it shows this one listing, not a whole
 * catalog page. `step` is 'match' for catalog entries and 'extract' for a lookup (its own clean
 * check, which counts toward the success rate).
 */
export const proposeMatch = async (
  run: RunState,
  service: ServiceSlug,
  match: MatchResult,
  entry: CatalogEntry,
  page: LastPage | undefined,
  foundTitle?: string,
  reviewKey = entry.nativeId,
  step: CheckRecord['step'] = 'match'
) => {
  const decided = await reviewItemModel.exists({
    kind: 'new_match',
    service,
    'proposed.nativeId': reviewKey,
    status: { $in: ['accepted', 'rejected'] },
    reviewedAt: { $gte: new Date(Date.now() - DECISION_MEMORY_MS) },
  });
  const checkId = new Types.ObjectId();
  if (decided) {
    // Still a clean check (it counts toward the success rate), just not a new proposal.
    await checkModel.create({
      _id: checkId,
      service,
      volumeId: match.volume?.id,
      url: entry.url,
      step,
      outcome: 'found',
      message: `review: already decided (${match.reason})`,
      codeVersion: run.codeVersion,
    });
    return;
  }

  const artifacts = page
    ? await saveArtifacts(String(checkId), page).catch(err => {
        logWarn({ err, service }, 'saving review artifacts failed');
        return undefined;
      })
    : undefined;
  await checkModel.create({
    _id: checkId,
    service,
    volumeId: match.volume?.id,
    url: entry.url,
    step,
    outcome: 'found',
    message: `review: ${match.reason}`,
    codeVersion: run.codeVersion,
    artifacts,
  });
  // One pending item per proposal; a later run that sees it again leaves the existing item alone.
  await reviewItemModel.updateOne(
    { kind: 'new_match', service, 'proposed.nativeId': reviewKey, status: 'pending' },
    {
      $setOnInsert: {
        kind: 'new_match',
        service,
        status: 'pending',
        volumeId: match.volume?.id,
        checkId,
        proposed: {
          nativeId: reviewKey,
          foundTitle: foundTitle ?? entry.title,
          reason: match.reason,
          listing: { service, ...entry },
        },
      },
    },
    { upsert: true }
  );
};
