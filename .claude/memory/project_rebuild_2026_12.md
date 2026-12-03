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
- **Catalog sources can add series** (`addsUnmatched`, Marvel): a listing with no similar title
  starting within a year of it becomes a new volume; anything closer goes to review.
- **Services live in code** (`SERVICES` in `packages/common/src/catalog.ts`), not a collection;
  the admin service screens are gone. No `work_items` collection: due work comes from `jobs` and
  `lastChecked` on volumes. No `users` collection yet: tokens carry `sub` and `role`.
- `packages/scraper` and `packages/lambda` are deleted.

## Limits to know

- **Live-site access:** since 2026-12-03, sessions reach the services through
  `node packages/worker/dist/probe.js` (allowed in Mike's local settings), which fetches or renders
  a page, or runs a whole catalog source, the way the worker does. Mike's Chrome (Claude in Chrome)
  is for exploring a site; production never depends on it.
- **Marvel Comics app** (verified live 2026-12-03): one page, `/series`, scrolled to the end in
  Chrome: 5,132 series in about 7 minutes, newest to oldest, ending at Marvel Comics (1939), which
  the adapter checks. It peaks at 1.33 GiB, so the worker is 2 GB (killed at 1 GB). Against the
  2023 catalog the first run confirms 3,490 volumes, adds 1,322 series JRC lacked, and queues 320
  for review (mostly the catalog's off-by-one years and the app's own duplicate titles).
- **DC Universe Infinite** (verified live 2026-12-03): the sitemap lists 2,058 series by URL only,
  so for any series not yet linked by UUID the worker reads its page once (server-rendered
  schema.org `ComicSeries`: real name, start date); a 404 there means gone, which happens to about
  1 in 90 sitemap entries. On the 2023 catalog the first run confirms 1,783 links, retires 174
  leads the sitemap dropped, adds 256 series, and queues 17 for review (mostly 2023 DC volumes
  with no year); it takes about 9 minutes, later runs under a minute.
- **Still unverified against live sites:** the Apple and Google adapters (synthetic fixtures,
  `packages/worker/src/__tests__/fixtures/README.md`). Hoopla, Libby, Kindle, VIZ,
  Webtoon, GlobalComix, Sweet Shop, and Silver Sprocket have no adapter yet. Hoopla notes: search
  (`/search?q=`) and title pages are allowed by robots.txt; series pages are server-rendered with
  each trade's issue range; its sitemaps don't separate comics from other media.
- **Automation identifies itself and never works around blocks** (Claude's line): honest
  User-Agent, robots.txt, pacing; no captcha solving, fingerprint spoofing, or proxy rotation.
- The 2023 links are hidden leads until a check confirms them, so a fresh deploy shows little
  availability until the worker runs.

## Before launch

Deploy needs Mike: the `jrc-admin` AWS profile, Atlas access, `.env.production`, then
`docs/runbook.md`. The failure review's private repo and scheduled task need the deployed API
(`docs/failure-review.md`). Mike's old per-package env files under `packages/*/config/` are still
on disk (untracked); nothing reads them now.
