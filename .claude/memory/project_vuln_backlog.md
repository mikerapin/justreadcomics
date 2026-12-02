---
name: project-vuln-backlog
description: npm audit and Dependabot status — cleared to 0 on v2 on 2026-12-02; open follow-ups that the upgrade pass surfaced
metadata:
  type: project
---

## Status (2026-12-02)

`npm audit --prefer-offline=false` on `v2`: **0 vulnerabilities** (was 118).

Dependabot scans `main` only, so its 264 open alerts stay open until `v2` merges to `main`. Every alert was checked against the `v2` lockfile: 85 are for packages `v2` no longer has (the CRA client lockfile, the stale server/lambda lockfiles, lerna's tree), and 179 are at patched versions. None are still vulnerable on `v2`. Dependabot's open PRs against `main` (#24–#41) are superseded the same way PR #17 was in May.

## How it was cleared (2026-12-02, one commit each)

| Commit    | Change                                                                | Why                                                                                     |
| --------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `7a55ba6` | Sync root lockfile with package.json                                  | Committed lockfile was out of sync; `npm ci` would refuse it                            |
| `9201e54` | Add `../../node_modules/@types` to server/scraper typeRoots           | Hoisted `@types/jest` was invisible; server build and every server/scraper suite failed |
| `6a8f06c` | mongoose 8.0.3 → 8.24.12                                              | Critical sanitizeFilter bypass, prototype pollution                                     |
| `98b8cb3` | multer 1.4.5-lts → 2.5.0                                              | DoS and file-size-limit bypass; API unchanged for our usage                             |
| `b0691bb` | nx 22.7.2 → 22.7.12                                                   | Command injection, socket exposure, path traversal                                      |
| `c0ff697` | Remove lerna + lerna.json                                             | Unused; carried critical handlebars and tar, plus sigstore/pacote chains                |
| `e2695da` | Add `eslint-import-resolver-typescript`                               | Config referenced it but it was never installed; pre-commit hook failed on any .ts file |
| `2e71210` | Turn off import/default, namespace, no-named-as-default-member for TS | False positives once the resolver loads; tsc already checks these                       |
| `4596fb9` | Nest `<Await>` render function as children                            | `react/no-children-prop` blocked the hook                                               |
| `e0de797` | react-router-dom 6 → 7.18.7                                           | Open-redirect fix has no 6.x backport; one cast fix in AdminTemplate                    |
| `918653b` | puppeteer 25.0.4 → 25.19.0                                            | zod 4.6.7 via chromium-bidi; drops ip-address, extract-zip, tar-fs chains               |
| `7adfdc0` | vitest + coverage-v8 → 4.1.12 (vite → 8.4.1)                          | Vitest mocker advisories; must move together or coverage-v8 can't load                  |
| `061f5aa` | `npm audit fix`                                                       | In-range transitive fixes (proxy-addr, body-parser, qs, ws, undici, …)                  |
| `8c07a13` | Remove `packages/server` and `packages/lambda` lockfiles              | Ignored by npm workspaces; Dependabot scanned them as live                              |
| `4fbdd57` | nx 22 → 24.1.0                                                        | nx 22 pins vulnerable axios, follow-redirects, minimatch, smol-toml                     |

## Gotchas learned

- **`.npmrc` sets `prefer-offline=true` with a repo-local `.npm-cache`.** npm resolves versions from cached packuments, so `npm view`, `npm install`, and `npm audit` see the registry as it was when the cache was filled. Pass `--prefer-offline=false` for any upgrade or audit work.
- **nx 24's `nx migrate` detects AI agents** and switches to an agent-driven run that creates git commits on its own. Run it with `--agentic=false` and without `--create-commits`.
- **nx 24 hides per-task logs** in non-TTY output. Add `--output-style=static`.

## Open follow-ups (not vulnerabilities)

1. **Deploy runtimes:** `buildspec.yml` moved to Node 22 on 2026-12-02 (commit `d1d2451`). The Elastic Beanstalk platform is set in AWS and must be Node 20+ for `@aws-sdk/client-s3`. `template.yml` (lambda, not deployed by CodeBuild) still says `nodejs18.x`. `ci.yml` (also Node 18) sits at the repo root, not `.github/workflows/`, so GitHub never runs it.
2. **`packages/lambda` build fails** on imports from `@justreadcomics/common/dist/{model,s3,util}` paths that don't exist. Its test script points at a `node_modules/jest` path that isn't there.
3. **Two scraper suites fail to load** (`actions/mass.test.ts`, `actions/indexed.test.ts`): puppeteer 25 is ESM-only and these suites import it unmocked.
4. **`common` and `shared-node` test scripts exit 1** (`"no test specified"`), so `npm test` always exits non-zero.
5. **`npm run lint` reports ~4,100 problems**: about 3,750 come from `dist/` and `coverage/` output that the root lint script doesn't ignore, and about 350 are in source. The pre-commit hook lints only staged files, so touching a file can mean fixing its old lint errors first.
6. **`@testing-library` 13 → 16** is no longer a security item (its nested minimatch is gone) but is still outdated.
7. **Creating a service doesn't navigate to it.** `AdminServiceEdit.tsx` calls `redirectDocument()` in a submit handler; that only builds a `Response` for loaders and actions, so the URL stays `/admin/service/new` and a second submit creates a duplicate. Use `useNavigate()`.
8. **`AdminTemplate.tsx` prints the auth token** on any admin page opened with `?token=` in the URL. Remove it or gate it to dev builds.
9. **CodeBuild leftovers:** `aws s3 sync` runs without `--delete`, so the old CRA `static/*` files stay in the bucket (clean them once by hand; `--delete` would break lazy chunks for open tabs). `cache: paths: node_modules` caches nothing, because the build moves `node_modules` away; cache `.npm-cache` instead.
