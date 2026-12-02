import express, { Request, Response } from 'express';
import { sign } from 'jsonwebtoken';
import bcrypt from 'bcrypt';
import { AuthClaims, verifyTokenMiddleware } from '@justreadcomics/shared-node/dist/middleware/auth';
import { logWarn } from '@justreadcomics/shared-node/dist/util/logger';

// One admin account from config for now; contributor accounts add a users collection later.
const authRouter = express.Router();

authRouter.get('/me', verifyTokenMiddleware, (req: Request, res: Response) => {
  const { sub, role } = res.locals.auth as AuthClaims;
  res.status(200).json({ sub, role });
});

authRouter.post('/login', async (req: Request, res: Response) => {
  const { username, password } = req.body ?? {};
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
    res.status(400).json({ msg: 'Username and password are required' });
    return;
  }

  // Always compare, so a wrong email takes as long as a wrong password and doesn't reveal the right one.
  const passwordOk = await bcrypt.compare(password, process.env.PASSWORD_HASH as string);
  const valid = passwordOk && username === process.env.EMAIL;
  if (!valid) {
    logWarn({ reason: username === process.env.EMAIL ? 'bad password' : 'unknown user' }, 'login failed');
    res.status(401).json({ msg: 'Invalid Credentials' });
    return;
  }

  const claims: Pick<AuthClaims, 'sub' | 'role'> = { sub: username, role: 'admin' };
  const token = sign(claims, process.env.TOKEN_KEY as string, { expiresIn: '7d' });
  res.status(200).json({ msg: 'Login successful', token });
});

export { authRouter };
