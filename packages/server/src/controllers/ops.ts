import { createHash, timingSafeEqual } from 'node:crypto';
import express, { NextFunction, Request, Response } from 'express';
import { isValidObjectId } from 'mongoose';
import { checkModel, CheckRecord, jobModel, JobRecord } from '@justreadcomics/shared-node/dist/model/catalog';
import { bearerToken } from '@justreadcomics/shared-node/dist/middleware/auth';
import { isArtifactKey, readArtifact } from '@justreadcomics/shared-node/dist/s3/s3';
import { HttpError } from '../http-error';

// The failure log, read-only, for the weekly Claude review task. It authenticates with its own
// token; the API stores only the token's SHA-256 (FAILURE_LOG_TOKEN_SHA256), so the token itself
// lives only in the task's secrets.
export const opsRouter = express.Router();

const sha256 = (value: string) => createHash('sha256').update(value).digest();

export const failureLogAuth = (req: Request, res: Response, next: NextFunction) => {
  const expected = process.env.FAILURE_LOG_TOKEN_SHA256;
  const token = bearerToken(req);
  if (!expected || !/^[0-9a-f]{64}$/i.test(expected)) {
    res.status(503).json({ msg: 'The failure log is not configured' });
    return;
  }
  if (!token || !timingSafeEqual(sha256(token), Buffer.from(expected, 'hex'))) {
    res.status(401).json({ msg: 'Invalid token' });
    return;
  }
  next();
};
opsRouter.use(failureLogAuth);

const DAY = 24 * 3_600_000;
const WEEK = 7 * DAY;
/** Saved pages expire after this many days (the bucket's lifecycle rule), before check rows do. */
const ARTIFACT_DAYS = 45;
const days = (value: unknown, fallback: number) => Math.max(1, Math.min(Number(value) || fallback, 60));

/** A saved page's key starts with its upload date (`checks/2026-12-02/...`); past 45 days it's gone. */
export const artifactAlive = (key: string | undefined, now = Date.now()) => {
  const uploaded = key ? Date.parse(key.split('/')[1] ?? '') : NaN;
  return !Number.isNaN(uploaded) && uploaded > now - ARTIFACT_DAYS * DAY;
};

/**
 * Per source, for the last four (or more) whole weeks: attempts, failures, skipped checks, and the
 * success rate, with empty weeks shown as such; plus failures by type and the most frequent
 * failure signatures this period, and the job's own status.
 *
 * An attempt is a lookup check or a whole catalog run (per-series catalog rows don't count, or one
 * broken run would vanish among thousands). Inconclusive checks are counted as skipped, not
 * attempts. Wrong matches from the review queue are listed but not counted: they're reviewed
 * when Mike gets to them, not when the check ran.
 */
opsRouter.get('/summary', async (req: Request, res: Response) => {
  const period = days(req.query.days, 7);
  const now = Date.now();
  const weekCount = Math.ceil(Math.max(period, 28) / 7);
  const since = new Date(now - weekCount * WEEK);
  const periodStart = new Date(now - period * DAY);
  const weekOf = { $floor: { $divide: [{ $subtract: [new Date(now), '$at'] }, WEEK] } };
  const keyDate = {
    $dateFromString: {
      dateString: { $substrCP: ['$artifacts.html', 7, 10] },
      onError: new Date(0),
      onNull: new Date(0)
    }
  };

  const [jobs, weekly, signatures, byType] = await Promise.all([
    jobModel.find({ intervalHours: { $exists: true } }).lean<JobRecord[]>(),
    checkModel.aggregate<{
      _id: { service: string; week: number };
      attempts: number;
      failures: number;
      skipped: number;
    }>([
      {
        $match: {
          at: { $gte: since },
          failureType: { $ne: 'wrong_match' },
          $or: [{ step: { $ne: 'match' } }, { outcome: 'failed' }]
        }
      },
      {
        $group: {
          _id: { service: '$service', week: weekOf },
          attempts: { $sum: { $cond: [{ $ne: ['$outcome', 'skipped'] }, 1, 0] } },
          failures: { $sum: { $cond: [{ $eq: ['$outcome', 'failed'] }, 1, 0] } },
          skipped: { $sum: { $cond: [{ $eq: ['$outcome', 'skipped'] }, 1, 0] } }
        }
      }
    ]),
    checkModel.aggregate<{
      _id: { service: string; signature: string };
      count: number;
      failureType: string;
      step: string;
      message: string;
      example: unknown;
      firstSeenInPeriod: Date;
      lastSeen: Date;
      withPage: number;
    }>([
      { $match: { at: { $gte: periodStart }, outcome: 'failed' } },
      { $sort: { at: -1 } },
      {
        $group: {
          _id: { service: '$service', signature: '$signature' },
          count: { $sum: 1 },
          failureType: { $first: '$failureType' },
          step: { $first: '$step' },
          message: { $first: '$message' },
          example: { $first: '$_id' },
          firstSeenInPeriod: { $min: '$at' },
          lastSeen: { $max: '$at' },
          withPage: { $sum: { $cond: [{ $gt: [keyDate, new Date(now - ARTIFACT_DAYS * DAY)] }, 1, 0] } }
        }
      },
      { $sort: { count: -1 } },
      { $limit: 50 }
    ]),
    checkModel.aggregate<{ _id: { service: string; type: string }; count: number }>([
      { $match: { at: { $gte: periodStart }, outcome: 'failed' } },
      { $group: { _id: { service: '$service', type: '$failureType' }, count: { $sum: 1 } } }
    ])
  ]);

  type Week = { weeksAgo: number; attempts: number; failures: number; skipped: number; successRate: number | null };
  const services = new Map<
    string,
    {
      service: string;
      lastSuccessAt?: string;
      lastError?: string;
      weeks: Week[];
      failuresByType: Record<string, number>;
    }
  >();
  const entryFor = (service: string) => {
    if (!services.has(service)) {
      const weeks = Array.from({ length: weekCount }, (_, weeksAgo) => ({
        weeksAgo,
        attempts: 0,
        failures: 0,
        skipped: 0,
        successRate: null
      }));
      services.set(service, { service, weeks, failuresByType: {} });
    }
    return services.get(service) as NonNullable<ReturnType<typeof services.get>>;
  };
  // Every source the worker knows appears, even one that has stopped producing checks.
  for (const job of jobs)
    Object.assign(entryFor(job._id), { lastSuccessAt: job.lastSuccessAt?.toISOString(), lastError: job.lastError });
  for (const row of weekly) {
    const week = entryFor(row._id.service).weeks[row._id.week];
    if (!week) continue;
    Object.assign(week, {
      attempts: row.attempts,
      failures: row.failures,
      skipped: row.skipped,
      successRate: row.attempts ? (row.attempts - row.failures) / row.attempts : null
    });
  }
  for (const row of byType) if (row._id.type) entryFor(row._id.service).failuresByType[row._id.type] = row.count;

  res.json({
    periodDays: period,
    generatedAt: new Date(now).toISOString(),
    services: [...services.values()],
    signatures: signatures.map((s) => ({
      service: s._id.service,
      signature: s._id.signature,
      count: s.count,
      failureType: s.failureType,
      step: s.step,
      message: s.message,
      exampleCheckId: String(s.example),
      checksWithSavedPage: s.withPage,
      firstSeenInPeriod: s.firstSeenInPeriod.toISOString(),
      lastSeen: s.lastSeen.toISOString()
    }))
  });
});

/** Recent failed checks, newest first, filtered by service and/or signature. */
opsRouter.get('/failures', async (req: Request, res: Response) => {
  const filter: Record<string, unknown> = {
    outcome: 'failed',
    at: { $gte: new Date(Date.now() - days(req.query.days, 7) * DAY) }
  };
  if (typeof req.query.service === 'string') filter.service = req.query.service;
  if (typeof req.query.signature === 'string') filter.signature = req.query.signature;
  const limit = Math.max(1, Math.min(Number(req.query.limit) || 50, 200));
  const checks = await checkModel.find(filter).sort({ at: -1 }).limit(limit).lean<CheckRecord[]>();
  res.json({
    data: checks.map((c) => ({
      id: String(c._id),
      at: c.at.toISOString(),
      service: c.service,
      volumeId: c.volumeId ? String(c.volumeId) : undefined,
      url: c.url,
      step: c.step,
      failureType: c.failureType,
      signature: c.signature,
      message: c.message,
      codeVersion: c.codeVersion,
      artifacts: { html: artifactAlive(c.artifacts?.html), screenshot: artifactAlive(c.artifacts?.screenshot) }
    }))
  });
});

/** A failed check's saved page: `html` (the page's HTML, decompressed) or `screenshot` (JPEG). */
opsRouter.get('/artifacts/:checkId/:kind', async (req: Request<{ checkId: string; kind: string }>, res: Response) => {
  const { checkId, kind } = req.params;
  if (kind !== 'html' && kind !== 'screenshot') throw new HttpError(404, 'Artifacts are html or screenshot');
  const check = isValidObjectId(checkId) ? await checkModel.findById(checkId).lean<CheckRecord>() : null;
  const key = check?.artifacts?.[kind];
  if (!key) throw new HttpError(404, 'No saved page for that check');
  if (!isArtifactKey(key)) throw new Error(`Check ${checkId} has a malformed artifact key`);
  if (!artifactAlive(key)) throw new HttpError(404, 'That saved page has expired');
  const body = await readArtifact(key);
  res
    .status(200)
    .type(kind === 'html' ? 'text/plain; charset=utf-8' : 'image/jpeg')
    .set('Content-Security-Policy', "default-src 'none'")
    .send(body);
});
