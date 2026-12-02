import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { MulterError } from 'multer';
import { isDbConnected } from '@justreadcomics/shared-node/dist/db/conn';
import { jobModel, JobRecord } from '@justreadcomics/shared-node/dist/model/catalog';
import { logError } from '@justreadcomics/shared-node/dist/util/logger';
import { authRouter } from './controllers/auth';
import { opsRouter } from './controllers/ops';
import { reviewRouter } from './controllers/review';
import { volumesRouter } from './controllers/volumes';

export const app = express();

// Fly's proxy is one hop in front, so rate limits see the real client address.
app.set('trust proxy', 1);

app.use(helmet());
const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);
app.use(cors({ origin: allowedOrigins }));
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ limit: '100kb', extended: true }));

app.get('/health', (req, res) => {
  const up = isDbConnected();
  res.status(up ? 200 : 503).json({ db: up ? 'up' : 'down' });
});

// For monitoring, not Fly's machine check: 503 when the worker hasn't finished a run in two hours
// (or never ran), when a source hasn't succeeded in two of its intervals plus an hour, or when a
// source has been failing for a day. Error details stay in the token-protected failure log.
app.get('/health/jobs', async (req, res) => {
  const now = Date.now();
  const all = await jobModel.find().lean<JobRecord[]>();
  const runner = all.find((job) => job._id === 'worker-run');
  const runnerStale = !runner?.lastSuccessAt || now - runner.lastSuccessAt.getTime() > 2 * 3_600_000;
  const jobs = all
    .filter((job) => job.intervalHours)
    .map((job) => {
      const sinceSuccess = job.lastSuccessAt ? now - job.lastSuccessAt.getTime() : Infinity;
      return {
        source: job._id,
        lastSuccessAt: job.lastSuccessAt?.toISOString(),
        failing: !!job.lastError,
        stale:
          sinceSuccess > (2 * (job.intervalHours as number) + 1) * 3_600_000 ||
          (!!job.lastError && sinceSuccess > 24 * 3_600_000)
      };
    });
  const healthy = !runnerStale && jobs.length > 0 && !jobs.some((job) => job.stale);
  res
    .status(healthy ? 200 : 503)
    .json({ worker: { lastRunAt: runner?.lastSuccessAt?.toISOString(), stale: runnerStale }, jobs });
});

app.post(
  '/api/auth/login',
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    message: { msg: 'Too many sign-in attempts. Try again in 15 minutes.' }
  })
);
// Per client address: a loose cap on reads, a tight one on writes.
const isRead = (method: string) => method === 'GET' || method === 'HEAD';
const tooMany = { msg: 'Too many requests. Wait a minute and try again.' };
app.use('/api', rateLimit({ windowMs: 60 * 1000, limit: 300, skip: (req) => !isRead(req.method), message: tooMany }));
app.use('/api', rateLimit({ windowMs: 60 * 1000, limit: 30, skip: (req) => isRead(req.method), message: tooMany }));
app.use('/api/auth', authRouter);
app.use('/api/volumes', volumesRouter);
app.use('/api/review', reviewRouter);
app.use('/api/ops/failure-log', opsRouter);

// Client mistakes (bad JSON, a body over the limit) keep their 4xx; everything else is a logged 500.
app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) return next(err);
  const status = (err as { status?: number; code?: string }).status ?? (err instanceof MulterError ? 400 : undefined);
  // 4xx are the client's to fix; 503 is a named, temporary server condition worth showing too.
  if (status && ((status >= 400 && status < 500) || status === 503)) {
    res.status(status).json({ msg: (err as Error).message });
    return;
  }
  logError({ err, method: req.method, path: req.originalUrl }, 'request failed');
  res.status(500).json({ msg: 'Server error' });
});
