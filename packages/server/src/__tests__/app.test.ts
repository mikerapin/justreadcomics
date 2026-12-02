import request from 'supertest';
import { sign } from 'jsonwebtoken';

let connected = false;
jest.mock('@justreadcomics/shared-node/dist/db/conn', () => ({ isDbConnected: () => connected }));
jest.mock('@justreadcomics/shared-node/dist/util/logger', () => ({ logError: jest.fn() }));

process.env.ALLOWED_ORIGINS = 'https://www.justreadcomics.com';
process.env.TOKEN_KEY = 'k';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { app } = require('../app') as typeof import('../app');

describe('app', () => {
  it('reports 503 from /health while the database is down, 200 once it is up', async () => {
    connected = false;
    expect((await request(app).get('/health')).status).toBe(503);
    connected = true;
    expect((await request(app).get('/health')).status).toBe(200);
  });

  it('only rate-limits login attempts, not the /auth/me probe', async () => {
    const token = sign({ sub: 'a', role: 'admin' }, 'k');
    for (let i = 0; i < 15; i++) {
      const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(200);
    }
    const statuses = [];
    for (let i = 0; i < 11; i++) statuses.push((await request(app).post('/api/auth/login').send({})).status);
    expect(statuses.slice(0, 10).every((s) => s === 400)).toBe(true);
    expect(statuses[10]).toBe(429);
  });

  it('keeps 4xx statuses for malformed or oversized bodies', async () => {
    const bad = await request(app).post('/api/series/create').set('content-type', 'application/json').send('{bad');
    expect(bad.status).toBe(400);
    const big = await request(app)
      .post('/api/series/create')
      .set('content-type', 'application/json')
      .send(JSON.stringify({ x: 'a'.repeat(200_000) }));
    expect(big.status).toBe(413);
  });

  it('answers a rate-limited login with JSON', async () => {
    const res = await request(app).post('/api/auth/login').send({});
    expect(res.status).toBe(429);
    expect(res.body.msg).toMatch(/Too many sign-in attempts/);
  });

  it('allows only the configured origins', async () => {
    const res = await request(app).get('/health').set('Origin', 'https://evil.example');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    const ok = await request(app).get('/health').set('Origin', 'https://www.justreadcomics.com');
    expect(ok.headers['access-control-allow-origin']).toBe('https://www.justreadcomics.com');
  });
});
