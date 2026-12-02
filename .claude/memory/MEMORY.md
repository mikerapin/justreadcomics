# Memory Index

## Active work (as of 2026-12-02)

Dependency pass on `v2` cleared `npm audit` to 0 and covers all 264 open Dependabot alerts on `main`; they close when `v2` merges to `main`. Pre-existing follow-ups are listed in `project_vuln_backlog.md`.

## Memory files

- [Security & Code-Quality Audit — Batch Processing Queue](security-audit-batches.md) — 4 prioritized batches (CRITICAL → HIGH → MEDIUM/LOW) covering credential exposure, hardening middleware, pattern modernization, and code quality. **All 4 batches complete as of 2026-05-19.**
- [Security Audit Complete — Constraints & Deferred Risks](project_security_audit_done.md) — env var requirements, CORS/MASS_IMPORT_KEY caller changes, cheerio pin constraint, deferred httpOnly cookie migration, and NOT IMPLEMENTED scraper stubs.
- [npm Vulnerability Backlog — 0 remaining on v2 (2026-12-02)](project_vuln_backlog.md) — commit-by-commit fixes, the prefer-offline and nx 24 gotchas, and pre-existing follow-ups (Node 18 deploy runtime, lambda build, scraper ESM suites, lint debt).
- [CRA→Vite Migration Complete](project_client_vite_migration.md) — toolchain facts (entry HTML location, env var API, test runner), coverage threshold rationale, jsdom pin, eslintrc.js gotcha.
