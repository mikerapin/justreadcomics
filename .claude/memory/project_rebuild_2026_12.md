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
- **Apple Books** (live 2026-12-03, from the worker container): on 100 random volumes, 24 found,
  52 not found, 24 inconclusive (13 hit the 200-result cap, 11 unsure), 0 for review. Found
  results checked by hand look right. Apple sells Marvel mostly as collections named without a
  series year ("Gambit Vol. 1"), so most Marvel volumes come back unsure; DC and Image name issues
  with the series year. A first pass (before `itemsForVolume` preferred dated items and lookups
  stopped queuing reviews) sent 19 of 100 to review, over 1,000 a week. From Claude sessions on
  Mike's Mac, TLS to any `*.apple.com` host stalls (TCP connects); the Docker container is fine.
- **Lookups never queue reviews** (2026-12-03): a lookup returns `found` only when sure, and
  `inconclusive` otherwise; Mike ruled out manual curation. Catalog sources still queue uncertain
  matches, and `knownTitlesOnly` makes a big mostly-unrelated catalog (GlobalComix) skip titles JRC
  lacks before describing them.
- **Google Books** needs an API key: keyless requests land on a shared project with a daily quota
  of 0 (HTTP 429), so the worker runs Google only when `GOOGLE_BOOKS_KEY` is set. With a key the
  default quota is 1,000 a day, so `perRun` is 40 an hour.
  Mike creates the key (`GOOGLE_BOOKS_KEY`); Claude doesn't create keys or accounts.
- **Hoopla** (lookup, live 2026-12-03): one GET per 100 results to Hoopla's GraphQL gateway
  (`patron-api-gateway.hoopladigital.com`, no robots.txt; it backs the allowed `/search?q=&kindId=10`)
  with `apollo-require-preflight: true`, the header its CSRF error asks for. No Chrome, no login, no
  Hoopla client name. About 1.1 requests and 3 s per volume. Sure only for one same-publisher series
  named with the volume's start year (end year breaks ties), or undated and first released that
  year with every result read. On 40 random volumes: 9 found, 24 not found, 7 inconclusive, none
  wrong among those checked by hand. `issuesAvailable` counts Hoopla's series, which can lump runs.
  Nobody has read Hoopla's terms of use yet.
- **GlobalComix** (catalog, weekly, `knownTitlesOnly`, live 2026-12-03): it carries DC (2,467
  comics), Marvel (380), and Top Cow (76) publisher catalogs besides ~34,000 independent ones. The
  adapter renders each publisher page (`/a/dc`, `/a/marvel`, `/a/top-cow`) in Chrome and reads the
  catalog API pages the site loads while scrolling (the API answers plain requests with 400), about
  5 minutes. Terms come from each comic's free, Gold, and for-sale counts on every run: DC series
  there are sold one by one, not in Gold. Per-series pages (0.4 to 6.7 MB, ~2,100 title matches)
  were too slow to describe. On the 2023 catalog: 2,923 listed, 1,568 found, 0 reviews. Most finds link a 2023
  DC volume with no year to the one dated GlobalComix series of its title (`undated-volume`); 25 of
  28 checkable ones match the year on DC's own page exactly, the other 3 are a year or two off.
- **VIZ** (catalog, weekly, `addsUnmatched`, live 2026-12-03): two plain HTML pages,
  `/manga-books/shonenjump/section/free-chapters` (287 series) and
  `/manga-books/vizmanga/section/free-chapters` (258), list every series in each membership's
  chapter vault with name and slug, no year. robots.txt disallows `/search` (and `series_titles.js`
  under it) and `/*/more`. JRC had no manga, so the first run adds 541 VIZ Media volumes without a
  year and sends 4 title collisions to review (Black Cat, Wolverine: Snikt!, Black Bird, I.O.N);
  later runs match all by slug, about 5 s. Not covered: VIZ's digital volumes for purchase.
- **Titles match only within a publisher** (2026-12-03): `matchEntry` ignores volumes from another
  publisher; `isNewVolume` still looks across publishers, so a title another publisher already uses
  goes to review rather than becoming a second volume.
- **Investigated 2026-12-03, no adapter yet:** Sweet Shop (2,801 series in `sitemap-series.xml`; a
  series spans several volumes, so mapping needs issue dates). DriveThruComics challenges the bot
  even on robots.txt (readers get through): blocked, not worked around. IDW's own site is a
  physical Shopify store (2 of 635 products digital): not a source. Libby, Kindle, Webtoon, Sweet
  Shop, and Silver Sprocket have no adapter yet.
- **Undated volumes** (2026-12-03): most 2023 DC volumes have no start year. A catalog listing
  dated like "100 Bullets (1999-)" whose title's only JRC volume is undated (same publisher, not
  linked elsewhere) is held until the listing ends, then linked if it's the only such listing for
  that volume; several go to review (dropped for `knownTitlesOnly`).
- **Automation identifies itself and never works around blocks** (Claude's line): honest
  User-Agent, robots.txt, pacing; no captcha solving, fingerprint spoofing, or proxy rotation.
- The 2023 links are hidden leads until a check confirms them, so a fresh deploy shows little
  availability until the worker runs.

## Before launch

Deploy needs Mike: the `jrc-admin` AWS profile, Atlas access, `.env.production`, then
`docs/runbook.md`. The failure review's private repo and scheduled task need the deployed API
(`docs/failure-review.md`). Mike's old per-package env files under `packages/*/config/` are still
on disk (untracked); nothing reads them now.
