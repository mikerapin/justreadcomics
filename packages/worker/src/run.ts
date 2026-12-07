// One worker run: started hourly by a Fly scheduled machine (or by hand), runs every source that's
// due, then exits. A database lease keeps two runs from overlapping; a 50-minute budget plus a hard
// exit at 55 minutes keeps a stuck run from becoming an always-on machine.
import { pathToFileURL } from 'node:url';

import type { ServiceSlug } from '@justreadcomics/common/dist/catalog.js';
import { createVolumeFromListing } from '@justreadcomics/shared-node/dist/catalog/volumes.js';
import { loadConfig } from '@justreadcomics/shared-node/dist/config.js';
import { connectToServer, disconnectFromServer } from '@justreadcomics/shared-node/dist/db/conn.js';
import {
  checkModel,
  jobModel,
  volumeModel,
} from '@justreadcomics/shared-node/dist/model/catalog.js';
import type {
  CheckRecord,
  JobRecord,
  VolumeRecord,
} from '@justreadcomics/shared-node/dist/model/catalog.js';
import {
  logError,
  logFatal,
  logInfo,
  logWarn,
} from '@justreadcomics/shared-node/dist/util/logger.js';
import type { Browser } from 'puppeteer';

import { closeBrowser, launch } from './browser.js';
import { failureTypeOf } from './sources/classify.js';
import { createContext } from './sources/fetch.js';
import { sources as allSources } from './sources/index.js';
import { addToIndex, buildIndex, isNewVolume, matchEntry, samePublisher } from './sources/match.js';
import {
  proposeMatch,
  recordFailure,
  recordFound,
  recordInconclusive,
  recordListed,
  recordMissing,
  type RunState,
} from './sources/record.js';
import {
  PageChangedError,
  type CatalogEntry,
  type CatalogSource,
  type LookupSource,
  type Source,
  type VolumeRef,
} from './sources/types.js';

const LEASE_MS = 55 * 60_000;
const BUDGET_MS = 50 * 60_000;
const REQUESTED_PER_RUN = 50;
const HOUR = 3_600_000;
// Due a little early, so Fly's schedule jitter or a slow boot can't push an hourly source to every
// other hour.
const DUE_SLACK_MS = 10 * 60_000;
// A listing this much smaller than the last good one is treated as broken, not as removals.
const MAX_SHRINK = 0.1;
// Runs in a row that must agree on a smaller listing before it becomes the baseline. The source
// reruns daily after a failure, so 3 leaves two days of failing /health/jobs for someone to look
// before the smaller listing starts retiring entries; a one-off bad page rarely repeats 3 times.
const SHRINK_RUNS_TO_ACCEPT = 3;
// Blocked runs in a row after which a source stops running until someone clears `pausedAt`.
const BLOCKED_RUNS_BEFORE_PAUSE = 2;
// Series pages a catalog run reads per run to backfill undated volumes' years. Only volumes that
// are due take a slot (never read cleanly, and past their retry-after date), so the first pass
// spreads over several runs instead of one long burst of fetches.
export const BACKFILLS_PER_RUN = 100;
// A failed read of a series page waits this long before the volume takes a slot again.
const BACKFILL_RETRY_MS = 7 * 24 * HOUR;
// A volume whose lookup failed comes back this much sooner than a full rotation.
const FAILED_RETRY_BACKDATE_MS = 3 * 24 * HOUR;

class BudgetExhausted extends Error {}
/** Cut off after the listing passed the size guard, while recording misses. */
class CutOffAfterGuard extends BudgetExhausted {}
/** Stopped before the first request to the site, so the site hasn't answered this run. */
class CutOffBeforeFetch extends BudgetExhausted {}
class SourceUnhealthy extends Error {}
class ListingShrank extends PageChangedError {}

/** Set by SIGTERM or SIGINT (a deploy updating the machine): loops stop at the next item. */
let stopRequested = false;
const shouldStop = (deadline: number) => stopRequested || Date.now() > deadline;

const toRef = (volume: VolumeRecord, service: ServiceSlug): VolumeRef => ({
  id: String(volume._id),
  title: volume.title,
  titleKey: volume.titleKey,
  startYear: volume.startYear,
  startYearCheckedAt: volume.startYearCheckedAt,
  startYearRetryAfter: volume.startYearRetryAfter,
  endYear: volume.endYear,
  publisher: volume.publisher,
  current: volume.availability?.[service],
});

const stepOf = (err: unknown): CheckRecord['step'] => {
  const name = (err as Error)?.name ?? '';
  const message = String((err as Error)?.message ?? '');
  if (err instanceof PageChangedError || err instanceof SyntaxError) return 'extract';
  if (/^Mongo|^Mongoose|ValidationError|CastError|VersionError/.test(name)) return 'write';
  if (/^robots\.txt/.test(message)) return 'robots';
  if (/Failed to launch/i.test(message)) return 'launch';
  return failureTypeOf(err) === 'browser_crash' ? 'render' : 'fetch';
};

const runCatalog = async (
  source: CatalogSource,
  ctx: ReturnType<typeof createContext>,
  run: RunState,
  deadline: number,
  job: JobRecord | null
) => {
  const { service } = source;
  // A listing that can't finish before the deadline would run past the lease; try next hour.
  if (source.listingMs && deadline - Date.now() < source.listingMs)
    throw new CutOffBeforeFetch(`${service}: not enough of the run left for its listing`);
  const volumes = (
    await volumeModel
      .find(
        {},
        {
          title: 1,
          titleKey: 1,
          startYear: 1,
          startYearCheckedAt: 1,
          startYearRetryAfter: 1,
          endYear: 1,
          publisher: 1,
          [`availability.${service}`]: 1,
        }
      )
      .lean<VolumeRecord[]>()
  ).map(v => toRef(v, service));
  const index = buildIndex(volumes, source.nativeIdFromUrl);
  const seen = new Set<string>();
  const stats = {
    listed: 0,
    found: 0,
    added: 0,
    review: 0,
    gone: 0,
    failed: 0,
    missing: 0,
    duplicates: 0,
    undated: 0,
  };
  const started = Date.now();
  let backfills = 0;
  const describeYear = async (entry: CatalogEntry) => {
    try {
      const page = await source.describe?.(entry, ctx);
      if (!page) {
        // Nothing back (a 404, a 410, a redirect off the series) isn't a page that was read: retry
        // later, and log it so a page that's gone for good doesn't only show as an undated volume.
        await recordFailure(run, {
          service,
          step: 'fetch',
          err: new Error(
            'The series page is gone or moved (404, 410, or a redirect off the series)'
          ),
          url: entry.url,
          page: ctx.last,
        });
        stats.failed += 1;
        return { year: undefined, failed: true };
      }
      return { year: page.startYear, failed: false };
    } catch (err) {
      // A block stops the source; any other failure costs this lookup only.
      if (failureTypeOf(err) === 'blocked') throw err;
      await recordFailure(run, { service, step: stepOf(err), err, url: entry.url, page: ctx.last });
      stats.failed += 1;
      return { year: undefined, failed: true };
    }
  };

  for await (const listed of source.list(ctx)) {
    if (shouldStop(deadline))
      throw new BudgetExhausted(`${service}: stopped mid-listing (budget or shutdown)`);
    stats.listed += 1;
    let entry = listed;
    let match = matchEntry(entry, index, source.nativeIdFromUrl);
    if (source.knownTitlesOnly && match.reason === 'no-title-match') continue;
    if (match.reason !== 'native-id' && source.describe) {
      // Not linked yet: the series' own page names it better than the listing does.
      let described: CatalogEntry | undefined;
      try {
        described = await source.describe(entry, ctx);
      } catch (err) {
        // A block stops the source. Any other failure costs this entry, not the whole listing: it
        // goes to the failure log, and no linked volume depends on it (those match by ID).
        if (failureTypeOf(err) === 'blocked') throw err;
        await recordFailure(run, {
          service,
          step: stepOf(err),
          err,
          url: entry.url,
          page: ctx.last,
        });
        stats.failed += 1;
        continue;
      }
      if (!described) {
        stats.gone += 1;
        continue;
      }
      entry = described;
      match = matchEntry(entry, index, source.nativeIdFromUrl);
    }
    if (match.confident) {
      // One page read per entry, however many volumes the ID links.
      let read: Awaited<ReturnType<typeof describeYear>> | undefined;
      for (const volume of match.volumes) {
        if (seen.has(volume.id)) {
          stats.duplicates += 1;
          continue;
        }
        seen.add(volume.id);
        if (
          match.reason === 'native-id' &&
          source.describe &&
          !volume.startYear &&
          !volume.startYearCheckedAt &&
          (!volume.startYearRetryAfter || volume.startYearRetryAfter <= new Date()) &&
          (read || backfills < BACKFILLS_PER_RUN)
        ) {
          // Linked to this service by ID but undated: the series page names its year. Marked once
          // the page was read cleanly, with a year or without. A failed read sets a retry-after
          // date, so a page that always fails doesn't take a slot every run. A block stops the run
          // before either is written.
          if (!read) backfills += 1;
          read ??= await describeYear(entry);
          const { year, failed } = read;
          if (!failed) {
            // Another volume with this title and year is a possible duplicate, not a year to write.
            // "Same title" is within one publisher: Marvel's Black Cat (2019) isn't DC's.
            const twin =
              year &&
              (
                await volumeModel
                  .find(
                    { titleKey: volume.titleKey, startYear: year, _id: { $ne: volume.id } },
                    { publisher: 1 }
                  )
                  .lean<Pick<VolumeRecord, 'publisher'>[]>()
              ).some(other => samePublisher(volume.publisher, other.publisher));
            if (twin) {
              await recordFailure(run, {
                service,
                step: 'match',
                err: new Error(
                  `Start year ${year} from the series page would duplicate another volume with this title and year`
                ),
                volumeId: volume.id,
                url: entry.url,
              });
              stats.failed += 1;
            }
            volume.startYearCheckedAt = new Date();
            const writeYear = year && !twin;
            await volumeModel.updateOne(
              { _id: volume.id, startYear: { $exists: false } },
              {
                $set: {
                  startYearCheckedAt: volume.startYearCheckedAt,
                  ...(writeYear ? { startYear: year } : {}),
                },
              }
            );
            if (writeYear) volume.startYear = year;
          } else {
            volume.startYearRetryAfter = new Date(Date.now() + BACKFILL_RETRY_MS);
            await volumeModel.updateOne(
              { _id: volume.id },
              { $set: { startYearRetryAfter: volume.startYearRetryAfter } }
            );
          }
        }
        await recordFound(run, service, volume, entry, 0, 'match');
        stats.found += 1;
      }
    } else if (match.reason === 'undated-volume') {
      // A title match to a volume with no start year says nothing about which run it is. No entry,
      // and the volume isn't marked seen, so what it already holds keeps its normal miss counting.
      // It gets a link once it has a year. Counted, so a run's stats show how many were held back.
      stats.undated += 1;
    } else if (!source.knownTitlesOnly) {
      // A series JRC doesn't have: add it, then list it like any match.
      const created =
        source.addsUnmatched && entry.title && isNewVolume(entry, index)
          ? await createVolumeFromListing({
              title: entry.title,
              startYear: entry.startYear,
              publisher: entry.publisher,
            })
          : undefined;
      if (created) {
        const volume = toRef(created, service);
        addToIndex(index, volume, entry.nativeId);
        volumes.push(volume);
        seen.add(volume.id);
        await recordFound(run, service, volume, entry, 0, 'match');
        stats.added += 1;
      } else {
        // The page is the whole catalog listing, so don't save it per entry; the entry is the evidence.
        await proposeMatch(run, service, match, entry);
        stats.review += 1;
      }
    }
  }
  // A clean listing retires what it leaves out, so first make sure it really is the whole catalog.
  const previous = Number((job?.stats as { listed?: number } | undefined)?.listed ?? 0);
  if (!stats.listed) throw new PageChangedError('The listing returned no series');
  if (previous && stats.listed < previous * (1 - MAX_SHRINK)) {
    // The baseline moves only after this many runs in a row agree on the new size.
    const agrees =
      job?.shrinkSize && Math.abs(stats.listed - job.shrinkSize) <= job.shrinkSize * MAX_SHRINK;
    const runs = agrees ? (job?.shrinkRuns ?? 0) + 1 : 1;
    if (runs < SHRINK_RUNS_TO_ACCEPT) {
      await jobModel.updateOne(
        { _id: service },
        // `shrinkSize` stays the streak's first size, so a slow slide can't chain its way through.
        { $set: { shrinkSize: agrees ? job?.shrinkSize : stats.listed, shrinkRuns: runs } },
        { upsert: true }
      );
      throw new ListingShrank(
        `Listing shrank from ${previous} to ${stats.listed} series (run ${runs} of ${SHRINK_RUNS_TO_ACCEPT} at this size); not treating the difference as removals yet`
      );
    }
    // Accepted: the new size is the baseline now, so a cut-off in the miss loop has nothing to undo.
    await jobModel.updateOne(
      { _id: service },
      { $set: { 'stats.listed': stats.listed }, $unset: { shrinkSize: '', shrinkRuns: '' } },
      { upsert: true }
    );
  }
  // A miss counts once per half interval, so a re-run soon after a cut-off run can't double it.
  const recentMs = (source.intervalHours * HOUR) / 2;
  for (const volume of volumes) {
    if (shouldStop(deadline))
      throw new CutOffAfterGuard(`${service}: stopped while recording misses`);
    const current = volume.current;
    if (!current || current.status === 'removed' || seen.has(volume.id)) continue;
    if (current.lastCheckedAt && Date.now() - current.lastCheckedAt.getTime() < recentMs) continue;
    await recordMissing(run, service, volume, current.url, 0, 'match');
    stats.missing += 1;
  }
  await recordListed(run, service, stats.listed, Date.now() - started);
  return stats;
};

const runLookup = async (
  source: LookupSource,
  ctx: ReturnType<typeof createContext>,
  run: RunState,
  deadline: number,
  runStart: Date
) => {
  const { service } = source;
  const projection = {
    title: 1,
    titleKey: 1,
    startYear: 1,
    endYear: 1,
    publisher: 1,
    [`availability.${service}`]: 1,
    lastChecked: 1,
  };
  // Volumes an admin asked to check first, then the ones this service checked longest ago.
  const requested = await volumeModel
    .find(requestedFor(service, runStart), projection)
    .limit(REQUESTED_PER_RUN)
    .lean<VolumeRecord[]>();
  const requestedIds = new Set(requested.map(v => String(v._id)));
  const rotation = await volumeModel
    .find({ _id: { $nin: requested.map(v => v._id) } }, projection)
    .sort({ [`lastChecked.${service}`]: 1, _id: 1 })
    .limit(source.perRun)
    .lean<VolumeRecord[]>();
  const stats = { checked: 0, found: 0, notFound: 0, inconclusive: 0, failed: 0 };
  const setLastChecked = (id: string, at: Date) =>
    volumeModel.updateOne({ _id: id }, { $set: { [`lastChecked.${service}`]: at } });
  // An admin's request counts as attempted by this source whatever the outcome. A block counts too:
  // a request can then clear without this source answering, but it checks the volume on its normal
  // rotation, and retrying a volume that keeps getting blocked would pause (or spend the quota of)
  // the source.
  const markAttempted = (id: string) =>
    requestedIds.has(id)
      ? volumeModel.updateOne({ _id: id }, { $set: { [`checkAttempted.${service}`]: new Date() } })
      : undefined;

  for (const record of [...requested, ...rotation]) {
    if (shouldStop(deadline)) {
      // Never reached a single volume: that's not a successful run.
      if (!stats.checked) throw new CutOffBeforeFetch(`${service}: no time left in this run`);
      break;
    }
    const volume = toRef(record, service);
    const started = Date.now();
    stats.checked += 1;
    try {
      const result = await source.lookup(ctx, volume);
      const ms = Date.now() - started;
      if (result.outcome === 'not_found') {
        await recordMissing(run, service, volume, ctx.last?.url, ms);
        stats.notFound += 1;
      } else if (result.outcome === 'inconclusive') {
        await recordInconclusive(run, service, volume, ctx.last?.url, result.reason, ms);
        stats.inconclusive += 1;
      } else {
        await recordFound(run, service, volume, result.entry, ms);
        stats.found += 1;
      }
      await setLastChecked(volume.id, new Date());
      await markAttempted(volume.id);
    } catch (err) {
      stats.failed += 1;
      await markAttempted(volume.id);
      const type = await recordFailure(run, {
        service,
        step: stepOf(err),
        err,
        volumeId: volume.id,
        page: ctx.last,
        ms: Date.now() - started,
      });
      // Blocked means stop asking this run; never retry around it.
      if (type === 'blocked') {
        logWarn({ service, err }, 'source blocked; stopping it for this run');
        throw Object.assign(new SourceUnhealthy(`blocked: ${(err as Error)?.message ?? err}`), {
          failureType: 'blocked',
        });
      }
      // Come back to it sooner than a full rotation, but not at the head of every run.
      await setLastChecked(volume.id, new Date(Date.now() - FAILED_RETRY_BACKDATE_MS));
    }
  }
  // A source that failed every check didn't succeed, whatever its counts say.
  if (stats.checked > 0 && stats.failed === stats.checked)
    throw new SourceUnhealthy(`all ${stats.checked} checks failed`);
  return stats;
};

/** Volumes an admin asked to check that this service hasn't attempted since the request. */
const requestedFor = (service: string, runStart: Date) => ({
  checkRequestedAt: { $lte: runStart },
  $expr: {
    $lt: [{ $ifNull: [`$checkAttempted.${service}`, new Date(0)] }, '$checkRequestedAt'],
  },
});

/** Blocked runs in a row. */
const blockedRunsOf = (job: JobRecord | null) => job?.blockedRuns ?? 0;

/**
 * Due when its interval has passed since the last success. After a failure it retries from the
 * failed run: a full interval after a block, at most a day after anything else.
 */
const isDue = (source: Source, job: JobRecord | null, now: number) => {
  const interval = source.intervalHours * HOUR;
  if (job?.lastError && job.lastRunAt) {
    // A block waits a full interval. A run cut off before its first request kept the count, but the
    // site saw nothing, so it retries like any other failure.
    const blocked = blockedRunsOf(job) > 0 && !job.cutOff;
    const wait = blocked ? interval : Math.min(interval, 24 * HOUR);
    return job.lastRunAt.getTime() + wait - DUE_SLACK_MS <= now;
  }
  return !job?.lastSuccessAt || job.lastSuccessAt.getTime() + interval - DUE_SLACK_MS <= now;
};

/** Runs every due source once. Exported for tests; `main` adds the lease, config, and exit. */
export const runOnce = async (
  options: { sources?: Source[]; budgetMs?: number; codeVersion?: string } = {}
) => {
  const runStart = new Date();
  const deadline = runStart.getTime() + (options.budgetMs ?? BUDGET_MS);
  const run: RunState = {
    codeVersion: options.codeVersion ?? process.env.GIT_SHA ?? 'dev',
    savedPerSignature: new Map(),
  };
  // One browser per run, launched on first use. A failed launch isn't retried on every item, and a
  // crashed browser is replaced.
  let browser: Promise<Browser> | undefined;
  const getBrowser = async () => {
    if (
      browser &&
      !(await browser.then(
        b => b.connected,
        () => true
      ))
    )
      browser = undefined;
    return (browser ??= launch());
  };
  const results: Record<string, unknown> = {};

  try {
    for (const source of options.sources ?? allSources()) {
      if (stopRequested) break;
      const job = await jobModel.findById(source.service).lean<JobRecord>();
      if (job?.pausedAt) {
        logWarn(
          { service: source.service, pausedAt: job.pausedAt },
          'source paused after blocks; skipped'
        );
        continue;
      }
      // A pending request brings a lookup source forward, but never past a failure's backoff: a
      // source that is blocked or failing waits its turn.
      const requested =
        source.kind === 'lookup' &&
        (!job?.lastError || (job.cutOff && !blockedRunsOf(job))) &&
        (await volumeModel.exists(requestedFor(source.service, runStart)));
      if (!requested && !isDue(source, job, runStart.getTime())) continue;
      const ctx = createContext({
        respectRobots: source.respectRobots,
        minDelayMs: source.minDelayMs,
        getBrowser,
      });
      let failed = false;
      let blocked = false;
      let cutOff = false;
      let cutOffBeforeGuard = false;
      let beforeFetch = false;
      let shrank = false;
      let error = '';
      let stats: unknown;
      try {
        if (source.kind === 'catalog') {
          stats = await runCatalog(source, ctx, run, deadline, job);
        } else {
          stats = await runLookup(source, ctx, run, deadline, runStart);
        }
      } catch (err) {
        failed = true;
        blocked = failureTypeOf(err) === 'blocked';
        cutOff = err instanceof BudgetExhausted;
        cutOffBeforeGuard = cutOff && !(err instanceof CutOffAfterGuard);
        beforeFetch = err instanceof CutOffBeforeFetch;
        shrank = err instanceof ListingShrank;
        error = String((err as Error)?.message || (err as Error)?.name || err);
        logError({ service: source.service, err }, 'source run failed');
        if (err instanceof BudgetExhausted) {
          // A cut-off run leaves a trace in the failure log too, so a source that never finishes
          // shows up as skipped runs instead of vanishing from the summary.
          await checkModel
            .create({
              service: source.service,
              step: 'fetch',
              outcome: 'skipped',
              message: error,
              codeVersion: run.codeVersion,
            })
            .catch(recordErr =>
              logError(
                { service: source.service, err: recordErr },
                'recording the cut-off run failed'
              )
            );
        } else if (!(err instanceof SourceUnhealthy)) {
          await recordFailure(run, {
            service: source.service,
            step: stepOf(err),
            err,
            page: ctx.last,
          }).catch(recordErr =>
            logError({ service: source.service, err: recordErr }, 'recording the failure failed')
          );
        }
      }
      results[source.service] = failed ? { error } : stats;
      const set: Record<string, unknown> = {
        lastRunAt: runStart,
        intervalHours: source.intervalHours,
      };
      const unset: Record<string, ''> = {};
      // Remembered so a run that was only cut short doesn't hold off admin requests like a failure.
      if (failed && cutOff) set.cutOff = true;
      else unset.cutOff = '';
      if (failed) {
        set.lastError = error;
        // The streak is runs in a row at the smaller size: any other failure breaks it, except a run cut short before it reached the size guard.
        if (!shrank && !cutOffBeforeGuard) Object.assign(unset, { shrinkSize: '', shrinkRuns: '' });
        if (blocked) {
          const runs = blockedRunsOf(job) + 1;
          set.blockedRuns = runs;
          // An official API (no robots.txt to honor) answers 403 or 429 when its quota runs out, and
          // the quota resets by itself: it backs off for a full interval but is never paused.
          if (runs >= BLOCKED_RUNS_BEFORE_PAUSE && source.respectRobots)
            Object.assign(set, { pausedAt: runStart, pausedReason: error });
        } else if (!beforeFetch) unset.blockedRuns = ''; // the site answered
      } else {
        Object.assign(set, { lastSuccessAt: runStart, stats });
        Object.assign(unset, { lastError: '', shrinkSize: '', shrinkRuns: '', blockedRuns: '' });
      }
      await jobModel.updateOne(
        { _id: source.service },
        Object.keys(unset).length ? { $set: set, $unset: unset } : { $set: set },
        { upsert: true }
      );
      logInfo(
        { service: source.service, ...(results[source.service] as object) },
        'source run finished'
      );
    }
    // A request is done once every lookup source has attempted it since it was made.
    // A paused source never runs, so it can't hold a request open.
    const paused = new Set(
      (await jobModel.find({ pausedAt: { $exists: true } }, { _id: 1 }).lean()).map(j => j._id)
    );
    const lookups = (options.sources ?? allSources()).filter(
      s => s.kind === 'lookup' && !paused.has(s.service)
    );
    if (lookups.length) {
      await volumeModel.updateMany(
        {
          checkRequestedAt: { $lte: runStart },
          $expr: {
            $and: lookups.map(s => ({
              $gte: [`$checkAttempted.${s.service}`, '$checkRequestedAt'],
            })),
          },
        },
        { $unset: { checkRequestedAt: '' } }
      );
    }
  } finally {
    const launched = await browser?.catch(() => undefined);
    if (launched) await closeBrowser(launched);
  }
  return results;
};

const acquireLease = async () => {
  const now = new Date();
  try {
    await jobModel.findOneAndUpdate(
      {
        _id: 'worker-run',
        $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lt: now } }],
      },
      { $set: { leaseUntil: new Date(now.getTime() + LEASE_MS), lastRunAt: now } },
      { upsert: true }
    );
    return true;
  } catch (err) {
    // The upsert collides with a lease another run still holds.
    if ((err as { code?: number }).code === 11000) return false;
    throw err;
  }
};

const main = async () => {
  // Without somewhere to save failure pages, production would keep none; fail at start instead.
  // CHECK_ARTIFACTS_DIR (a local folder) stands in for the bucket when testing the image locally.
  const needsBucket = process.env.NODE_ENV === 'production' && !process.env.CHECK_ARTIFACTS_DIR;
  loadConfig(['DATABASE_URL', ...(needsBucket ? ['CHECK_ARTIFACTS_BUCKET'] : [])]);
  process.on('uncaughtException', err => {
    logFatal(err, 'uncaught exception in worker');
    process.exit(1);
  });
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      logWarn(`${signal}: finishing the current item, then stopping`);
      stopRequested = true;
    });
  }
  setTimeout(() => {
    logFatal('worker run passed 55 minutes; exiting');
    process.exit(2);
  }, LEASE_MS).unref();

  await connectToServer();
  if (!(await acquireLease())) {
    logInfo('another worker run holds the lease; exiting');
    await disconnectFromServer();
    return;
  }
  try {
    await runOnce();
    await jobModel.updateOne({ _id: 'worker-run' }, { $set: { lastSuccessAt: new Date() } });
  } finally {
    await jobModel
      .updateOne({ _id: 'worker-run' }, { $unset: { leaseUntil: '' } })
      .catch(err => logError(err, 'releasing the run lease failed; it expires on its own'));
    await disconnectFromServer().catch(err =>
      logError(err, 'closing the database connection failed')
    );
  }
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    () => process.exit(0),
    err => {
      logFatal(err, 'worker run failed');
      process.exit(1);
    }
  );
}
