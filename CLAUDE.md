# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

Just Read Comics is a utility for comic fans to discover where they can read the comics they want. Users search for a series volume and see which services carry it, fully or partly, and on what terms (free, subscription, library, purchase) — subscription services (DC Universe Infinite, the Marvel Comics app, Kindle Unlimited), libraries (Hoopla, Libby), and stores (Kindle, Apple Books, Google Play Books, and others). The goal is to give readers a single place to answer "where can I read this?" without checking every service manually.

This project is actively in progress.

## Monorepo Structure

npm workspaces + Nx. Packages must be built in dependency order — `common` and `shared-node` always first, since all other packages import from their `dist/` output.

| Package                       | Purpose                                                                                    | Port |
| ----------------------------- | ------------------------------------------------------------------------------------------ | ---- |
| `@justreadcomics/common`      | Browser-safe catalog types, the service list (`catalog.ts`), name helpers                  | —    |
| `@justreadcomics/shared-node` | Node-only: config loader, Mongoose models, availability rules, auth middleware, S3, logger | —    |
| `@justreadcomics/client`      | React SPA (Vite + React)                                                                   | 3000 |
| `@justreadcomics/server`      | Express REST API                                                                           | 8090 |
| `@justreadcomics/worker`      | Hourly availability runs (plain HTTP and headless Chrome), the 2023 catalog migration      | —    |

## Commands

```bash
# Build shared packages first (required before starting/building anything else)
npm run common

# Start all packages in dev mode
npm run start:dev

# Run all tests
npm test

# Run tests for a specific package
nx test @justreadcomics/worker

# Run a single test file
npx jest packages/server/src/__tests__/volumes.test.ts      # server (Jest)
npx vitest run packages/worker/src/__tests__/run.test.ts    # worker, shared-node, client (Vitest)

# One worker run locally, in the production image
docker compose --profile worker run --rm worker

# Lint / format
npm run lint
npm run lint:fix
npm run format
```

## Known Constraints & Gotchas

### Environment Config

The API loads `<repo root>/.env.${NODE_ENV}` (`.env.development` or `.env.production`, both gitignored) through `loadConfig` in `packages/shared-node/src/config.ts`, imported first by `packages/server/src/env.ts`. It exits naming any required key that's missing; values already in the environment win, so containers take config from the host. `.env.example` lists every key, and `docs/runbook.md` covers production secrets (`scripts/sync-fly-secrets.sh`).

Required for the API: `DATABASE_URL`, `TOKEN_KEY`, `EMAIL`, `PASSWORD_HASH`, `ALLOWED_ORIGINS`.

### CommonJS Imports from `@justreadcomics/common`

When importing from the package root `@justreadcomics/common`, use default imports or `import * as` syntax to avoid CJS compatibility issues. Named imports from built subpaths (`@justreadcomics/common/dist/catalog`) work in Node and in the client as long as the subpath is listed in `optimizeDeps.include` in `packages/client/vite.config.ts`:

```typescript
// ✓ Good
import CommonTypes from '@justreadcomics/common';
import * as CommonExports from '@justreadcomics/common';

// ✗ Avoid
import { SERVICES } from '@justreadcomics/common';
```

The package is built as CJS; named imports may fail in some contexts. Default or namespace imports are stable.

## Architecture

### Data Flow

The client reads volumes and availability from `server` (`/api/volumes`) and admins work the review queue there (`/api/review`). The worker (`packages/worker`) runs hourly on a Fly scheduled machine: each source checks services and writes `checks` rows and availability through the rules in `packages/shared-node/src/catalog/availability.ts`. Nothing else writes availability except accepting a review item. Production setup and recovery: `docs/runbook.md`; costs: `docs/costs.md`; failures and fixes: `docs/failure-review.md`.

### Key Domain Concepts

- **Volume**: a series volume (`volumes` collection in database `jrc`), for example "Saga (2012)": `title`, `titleKey` (groups volumes of one title), `slug`, `startYear`. `/series/:id/:slug` is its page.
- **Services**: defined in code (`SERVICES` in `packages/common/src/catalog.ts`); a slug is the only allowed `availability` key.
- **Availability**: one entry per volume per service: `listed` (shown), `unverified` (a 2023 lead, hidden), or `removed` (hidden), with terms (free, subscription, library, purchase), coverage (full, partial, unknown), issue counts, and the link. Only a clean check changes it; two clean misses remove a listed entry; a failed check never touches it.
- **Checks**: one row per attempt (the failure log, kept 60 days), with a failure type and a grouping signature; failures save the page the source saw.
- **Review queue** (`review_items`): uncertain matches from checks and reader reports. Accepting applies the listing (creating the volume if needed); rejecting logs a `wrong_match` failure.

### Worker sources

Each service is an adapter in `packages/worker/src/sources/adapters/`: a **catalog** source lists the service's whole catalog (the DC sitemap, the Marvel Comics app's series page) and the run matches entries to volumes, adding series JRC lacks when the source sets `addsUnmatched`; a listing that has a start year gets no title-only link to a volume without one (only the service's own ID or URL links it; the run counts these as `undated` in its stats), until something gives the volume a year: an admin sets it, or, for a DC-linked volume, DC's series page. When neither side has a year, the link is made only if the listing's publisher has exactly one volume of that title; a **lookup** source searches one volume at a time (Apple Books, Google Play Books), about 50 an hour, oldest first. Requests identify as `JustReadComicsBot`, honor robots.txt, pace per host, and never work around a block. Pages that need JavaScript go through `ctx.renderPage` (headless Chrome via `packages/worker/src/browser.ts`, which always closes the browser and caps each item). To try a URL or a whole catalog source against the live site without a database: `node packages/worker/dist/probe.js <url> [--render <selector>]` or `--source <service slug>`.

## Git Workflow

**Never push to the remote repository automatically.** Always:

1. Draft a detailed commit message describing what changed and why.
2. Present the message to the user for approval before committing.
3. Wait for explicit user instruction before running `git push`.

This applies to all branches and all contributors.

## Memory & Progress

Session progress, decisions, and context are saved in `.claude/memory/` (see the index at `.claude/memory/MEMORY.md`). These files are **committed to git** and shared with all contributors. They include:

- Architectural decisions and the reasoning behind them
- Known constraints, workarounds, or non-obvious behaviors
- In-progress work or partially completed features
- Any context that isn't obvious from reading the code or git history

**Read `.claude/memory/MEMORY.md` to catch up on decisions from prior sessions.**

## Commit Messages

Follows Conventional Commits (enforced by commitlint + husky):

```
<type>(<scope>): <subject>
```

Types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`. Subject must be lowercase, max 72 chars total header.

## Testing

Tests live in `src/__tests__/` in each package.

- **Client** — Vitest + jsdom. Config in `packages/client/vite.config.ts`.
- **Server** — Jest + ts-jest, against an in-memory MongoDB (`mongodb-memory-server`). Config in `packages/server/jest.config.ts`.
- **Worker** — Vitest. The run loop runs end to end against an in-memory MongoDB and a local stand-in server; browser tests run where Chrome is installed (`npx puppeteer browsers install chrome-headless-shell`) and skip elsewhere. CI runs a Chrome launch check inside the worker image. Fixtures marked synthetic in `fixtures/README.md` should be replaced with real saved pages.
- **shared-node** — Vitest.

All packages import from `@justreadcomics/common/dist/` and `@justreadcomics/shared-node/dist/`, so those packages must be built (`npm run common`) before running tests.
