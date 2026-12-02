import { NextFunction, Request, Response } from 'express';
import { JsonWebTokenError, verify } from 'jsonwebtoken';
import { logWarn } from '../util/logger';

export type Role = 'admin' | 'contributor';
export interface AuthClaims {
  sub: string;
  role: Role;
}

const isRole = (value: unknown): value is Role => value === 'admin' || value === 'contributor';

export const bearerToken = (req: Request) => req.headers.authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];

export const verifyTokenMiddleware = (req: Request, res: Response, next: NextFunction) => {
  const token = bearerToken(req);
  if (!token) {
    res.status(403).json({ msg: 'A token is required' });
    return;
  }
  if (!process.env.TOKEN_KEY) {
    next(new Error('TOKEN_KEY is not set'));
    return;
  }
  let claims: unknown;
  try {
    claims = verify(token, process.env.TOKEN_KEY);
  } catch (err) {
    if (!(err instanceof JsonWebTokenError)) {
      next(err);
      return;
    }
    logWarn({ reason: err.name }, 'token rejected');
    res.status(401).json({ msg: 'Invalid token' });
    return;
  }
  // Tokens from before roles existed get a 401, so the client clears them and asks for a new login.
  const { sub, role } = (claims ?? {}) as Partial<AuthClaims>;
  if (typeof sub !== 'string' || !isRole(role)) {
    res.status(401).json({ msg: 'Sign in again' });
    return;
  }
  res.locals.auth = { sub, role } satisfies AuthClaims;
  next();
};

export const requireRole = (role: Role) => (req: Request, res: Response, next: NextFunction) => {
  if ((res.locals.auth as AuthClaims | undefined)?.role !== role) {
    res.status(403).json({ msg: 'Not allowed' });
    return;
  }
  next();
};

export const adminOnly = [verifyTokenMiddleware, requireRole('admin')];
