import express from 'express';
import { Request, Response } from 'express';
import { sign, verify } from 'jsonwebtoken';
import bcrypt from 'bcrypt';

// most of the auth business here was taken from this guide:
//   https://hackernoon.com/how-to-add-authentication-to-a-full-stack-mern-web-application

const authRouter = express.Router();

const EMAIL = process.env.EMAIL;
const PASSWORD_HASH = process.env.PASSWORD_HASH;
const TOKEN = process.env.TOKEN_KEY || '';

if (!PASSWORD_HASH) {
  console.warn(
    '[auth] PASSWORD_HASH is not set — all login attempts will fail. Run: PASSWORD=yourpassword npx ts-node scripts/hash-password.ts'
  );
}

authRouter.get('/me', (req: Request, res: Response) => {
  const token = String(req.headers.authorization)
    .replace(/^Bearer|^jwt/i, '')
    .replace(/^\s+|\s+$/gi, '');

  try {
    if (!token) {
      res.status(403).json({
        statusCode: 403,
        msg: 'A token is required for authentication'
      });
      return;
    }
    /* Verifying the token. */
    if (!process.env.TOKEN_KEY) {
      console.error('[auth] TOKEN_KEY is not set — cannot verify tokens');
      res.status(500).json({
        statusCode: 500,
        msg: 'Server misconfigured'
      });
      return;
    }
    verify(token, process.env.TOKEN_KEY);
    res.status(200).json({});
  } catch (err) {
    res.status(401).json({
      statusCode: 401,
      msg: 'Invalid Token'
    });
  }
});

/* If the email and password are correct, then return a token. */
authRouter.post('/login', async (req: Request, res: Response) => {
  const { username, password } = req.body;

  const passwordValid = PASSWORD_HASH ? await bcrypt.compare(password, PASSWORD_HASH) : false;

  if (username === EMAIL && passwordValid) {
    const token = sign({ username, sub: username }, TOKEN, {
      expiresIn: '7d'
    });
    res.status(200).json({
      statusCode: 200,
      msg: 'Login successful',
      token
    });
    return;
  }
  res.status(401).json({
    statusCode: 401,
    msg: 'Invalid Credentials'
  });
});

export { authRouter };
