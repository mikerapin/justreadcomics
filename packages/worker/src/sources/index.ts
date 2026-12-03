import { appleBooks } from './adapters/apple-books.js';
import { dcUniverseInfinite } from './adapters/dc-universe-infinite.js';
import { globalcomix } from './adapters/globalcomix.js';
import { googlePlayBooks } from './adapters/google-play-books.js';
import { hoopla } from './adapters/hoopla.js';
import { marvelComicsApp } from './adapters/marvel-comics-app.js';
import { viz } from './adapters/viz.js';
import type { Source } from './types.js';

// Every source the worker runs. Adding a service: write an adapter, add it here, and add its slug to
// SERVICES in packages/common/src/catalog.ts.
export const sources = (): Source[] => [
  marvelComicsApp(),
  dcUniverseInfinite(),
  appleBooks(),
  // Keyless requests land on a shared project with no quota (HTTP 429): Google runs only with a key.
  ...(process.env.GOOGLE_BOOKS_KEY ? [googlePlayBooks()] : []),
  hoopla(),
  globalcomix(),
  viz(),
];
