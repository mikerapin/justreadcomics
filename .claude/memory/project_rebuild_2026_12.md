---
name: project-rebuild-2026-12
description: The December 2026 partial rebuild (branch `rebuild`): what changed, decisions that differ from the architecture review's verdict, and what's left before launch
metadata:
  type: project
---

Branch `rebuild` (off `v2`) carries the six build steps from the architecture review
(`claudeOS/justreadcomics/specs/architecture-review/3-verdict.md`), committed locally on 2026-12-02:
ops (`34ba919`), browser layer (`96d976f`), data model and migration (`cacf565`), read API and
screens (`4534573`), worker (`899bfd8`), failure log (`3a30b31`). Nothing is pushed or deployed.

## Decisions that differ from the verdict

- **Availability is scraped from every service's own site** (Mike, 2026-12-02): no hand curation,
  no partner or feed requests. The verdict's permission gating, "not checked by JRC" lines, and
  request list are gone.
- **The worker holds database credentials and runs every source** (plain HTTP and Chrome) as one
  hourly batch. The verdict's private claim/result protocol between API and worker was skipped:
  simpler, at the cost of Chrome running in a process that can reach the database.
- **Services live in code** (`SERVICES` in `packages/common/src/catalog.ts`), not a collection;
  the admin service screens are gone. No `work_items` collection: due work comes from `jobs` and
  `lastChecked` on volumes. No `users` collection yet: tokens carry `sub` and `role`.
- `packages/scraper` and `packages/lambda` are deleted.

## Limits to know

- **Adapters are unverified against live sites.** This environment couldn't fetch the services
  (auto mode refused, and `curl` is denied in `.claude/settings.json`), so the DC sitemap, Apple,
  and Google adapters were built from documented formats and the 2023 URLs, with synthetic
  fixtures (`packages/worker/src/__tests__/fixtures/README.md`). Marvel Comics app, Hoopla, Libby,
  Kindle, VIZ, Webtoon, GlobalComix, Sweet Shop, and Silver Sprocket have no adapter yet: their
  page structure was never seen.
- **Automation identifies itself and never works around blocks** (Claude's line): honest
  User-Agent, robots.txt, pacing; no captcha solving, fingerprint spoofing, or proxy rotation.
- The 2023 links are hidden leads until a check confirms them, so a fresh deploy shows little
  availability until the worker runs.

## Before launch

Deploy needs Mike: the `jrc-admin` AWS profile, Atlas access, `.env.production`, then
`docs/runbook.md`. The failure review's private repo and scheduled task need the deployed API
(`docs/failure-review.md`). Mike's old per-package env files under `packages/*/config/` are still
on disk (untracked); nothing reads them now.
