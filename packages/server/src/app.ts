import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { MulterError } from 'multer';
import { isDbConnected } from '@justreadcomics/shared-node/dist/db/conn';
import { logError } from '@justreadcomics/shared-node/dist/util/logger';
import { authRouter } from './controllers/auth';
import { seriesRouter } from './controllers/series';
import { servicesRouter } from './controllers/services';
import { queueRouter } from './controllers/queue';
import { userQueueRouter } from './controllers/user-queue';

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
app.use('/api', rateLimit({ windowMs: 60 * 1000, limit: 300, skip: (req) => !isRead(req.method) }));
app.use('/api', rateLimit({ windowMs: 60 * 1000, limit: 30, skip: (req) => isRead(req.method) }));
app.use('/api/auth', authRouter);
app.use('/api/series', seriesRouter);
app.use('/api/services', servicesRouter);
app.use('/api/queue', queueRouter);
app.use('/api/user-queue', userQueueRouter);

// Client mistakes (bad JSON, a body over the limit) keep their 4xx; everything else is a logged 500.
app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) return next(err);
  const status = (err as { status?: number; code?: string }).status ?? (err instanceof MulterError ? 400 : undefined);
  if (status && status >= 400 && status < 500) {
    res.status(status).json({ msg: (err as Error).message });
    return;
  }
  logError({ err, method: req.method, path: req.originalUrl }, 'request failed');
  res.status(500).json({ msg: 'Server error' });
});
