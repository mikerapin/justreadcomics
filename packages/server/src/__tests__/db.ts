import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { sign } from 'jsonwebtoken';

// A throwaway MongoDB per test file, so API tests run real queries.
let server: MongoMemoryServer;

export const startDb = async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri(), { dbName: 'jrc-test' });
};

export const stopDb = async () => {
  await mongoose.disconnect();
  await server?.stop();
};

export const clearDb = async () => {
  const db = mongoose.connection.db;
  if (db) await Promise.all((await db.collections()).map((c) => c.deleteMany({})));
};

export const TOKEN_KEY = 'test-token-key';
export const adminToken = () => `Bearer ${sign({ sub: 'admin@example.com', role: 'admin' }, TOKEN_KEY)}`;
export const contributorToken = () => `Bearer ${sign({ sub: 'c@example.com', role: 'contributor' }, TOKEN_KEY)}`;

export const setTestEnv = () => {
  process.env.TOKEN_KEY = TOKEN_KEY;
  process.env.ALLOWED_ORIGINS = 'http://localhost:3000';
  process.env.IMAGE_BASE_URL = 'https://images.example/';
};
