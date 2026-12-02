import express from 'express';
import request from 'supertest';
import { sign, verify } from 'jsonwebtoken';
import { authRouter } from '../controllers/auth';

const mockCompare = jest.fn();
jest.mock('bcrypt', () => ({ compare: (...args: unknown[]) => mockCompare(...args) }));

const KEY = 'test-secret-key-for-jwt-signing';
const app = express();
app.use(express.json());
app.use('/auth', authRouter);

beforeAll(() => {
  process.env.EMAIL = 'admin@example.com';
  process.env.PASSWORD_HASH = '$2b$12$fakehash';
  process.env.TOKEN_KEY = KEY;
});
beforeEach(() => mockCompare.mockReset());

describe('POST /auth/login', () => {
  it('returns an admin token on valid credentials', async () => {
    mockCompare.mockResolvedValue(true);
    const res = await request(app).post('/auth/login').send({ username: 'admin@example.com', password: 'pw' });
    expect(res.status).toBe(200);
    expect(verify(res.body.token, KEY)).toMatchObject({ sub: 'admin@example.com', role: 'admin' });
  });

  it('returns 401 on a wrong password or username', async () => {
    mockCompare.mockResolvedValue(false);
    expect((await request(app).post('/auth/login').send({ username: 'admin@example.com', password: 'x' })).status).toBe(
      401
    );
    mockCompare.mockResolvedValue(true);
    expect(
      (await request(app).post('/auth/login').send({ username: 'other@example.com', password: 'pw' })).status
    ).toBe(401);
  });

  it.each([[{}], [{ username: 'admin@example.com' }], [{ username: 'admin@example.com', password: 42 }]])(
    'returns 400 for %j without calling bcrypt',
    async (body) => {
      const res = await request(app).post('/auth/login').send(body);
      expect(res.status).toBe(400);
      expect(mockCompare).not.toHaveBeenCalled();
    }
  );

  it('returns 400 when there is no JSON body at all', async () => {
    const bare = express();
    bare.use('/auth', authRouter);
    expect((await request(bare).post('/auth/login')).status).toBe(400);
  });
});

describe('GET /auth/me', () => {
  it('returns 403 without an Authorization header', async () => {
    expect((await request(app).get('/auth/me')).status).toBe(403);
  });

  it('returns 401 for a bad token', async () => {
    expect((await request(app).get('/auth/me').set('Authorization', 'Bearer nope')).status).toBe(401);
  });

  it('returns the claims for a good token', async () => {
    const token = sign({ sub: 'admin@example.com', role: 'admin' }, KEY);
    const res = await request(app).get('/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ sub: 'admin@example.com', role: 'admin' });
  });
});

describe('tokens without a role claim', () => {
  it('get a 401 so the client asks for a fresh login', async () => {
    const legacy = sign({ username: 'admin@example.com', sub: 'admin@example.com' }, KEY);
    expect((await request(app).get('/auth/me').set('Authorization', `Bearer ${legacy}`)).status).toBe(401);
  });
});
