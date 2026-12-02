---
name: jrc-conventions
description: JRC monorepo conventions — commit format, build order, import patterns, env config, deploy rules. Load when making commits, adding packages or worker sources, or when conventions are unclear.
user-invocable: false
---

## Commit Format

Conventional Commits, enforced by commitlint. Format: `<type>(<scope>): <subject>`

- All lowercase, subject ≤72 chars total, no trailing period
- Allowed types: `feat` `fix` `docs` `style` `refactor` `perf` `test` `build` `ci` `chore` `revert`
- Scope = affected package (e.g. `worker`, `client`, `server`, `common`, `shared-node`, `catalog`, `ops`)
- **Never commit or push automatically.** Draft message → present to Mike → wait for explicit approval before `git commit`. Never run `git push` without instruction.

## Build Order

`@justreadcomics/common` and `@justreadcomics/shared-node` must build first — all other packages import from their `dist/`. Always run `npm run common` before starting or building anything else.

```bash
npm run common          # build shared packages first
npm run start:dev       # start all in dev mode
nx test @justreadcomics/worker    # test a specific package
npx jest packages/server/src/__tests__/file.test.ts      # single server test (Jest)
npx vitest run packages/worker/src/__tests__/file.test.ts  # single worker test (Vitest)
```

## Import Pattern from @justreadcomics/common

Package is built as CJS. From the package root, use default or namespace imports. Named imports from built subpaths (`@justreadcomics/common/dist/catalog`) work in Node and in the client when the subpath is in `optimizeDeps.include` in `packages/client/vite.config.ts`:

```typescript
// ✓ correct
import * as CommonExports from '@justreadcomics/common';
import { SERVICES, toTitleKey } from '@justreadcomics/common/dist/catalog';

// ✗ avoid
import { SERVICES } from '@justreadcomics/common';
```

## Env Config

One env file per environment at the repo root (`.env.development`, `.env.production`; gitignored), loaded by `loadConfig` in `packages/shared-node/src/config.ts`, which throws naming missing keys. The API imports `src/env.ts` first; the worker calls `loadConfig` in `run.ts`. `.env.example` lists every key. Production values reach Fly only through `scripts/sync-fly-secrets.sh`.

## Packages

| Package                       | Purpose                                              | Port |
| ----------------------------- | ---------------------------------------------------- | ---- |
| `@justreadcomics/common`      | Catalog types, service list, name helpers            | —    |
| `@justreadcomics/shared-node` | Config, models, availability rules, auth, S3, logger | —    |
| `@justreadcomics/client`      | React SPA (Vite)                                     | 3000 |
| `@justreadcomics/server`      | Express REST API                                     | 8090 |
| `@justreadcomics/worker`      | Hourly availability runs; catalog migration          | —    |

## Worker Sources

Each service is an adapter in `packages/worker/src/sources/adapters/`, registered in `sources/index.ts`, with its slug in `SERVICES` (`packages/common/src/catalog.ts`). A catalog source lists the whole catalog (`list`); a lookup source checks one volume (`lookup`). Fetch only through the context (`ctx.fetchPage`, `ctx.renderPage`): it identifies JRC honestly, honors robots.txt, paces requests, and detects blocks. Never work around a block. Write availability only through `record.ts`. Test against saved pages in `src/__tests__/fixtures/`.

## Session Memory

Read `.claude/memory/MEMORY.md` at session start to catch decisions from prior sessions. Write architectural decisions, constraints, and in-progress work back to `.claude/memory/` — these files are committed and shared with all contributors.
