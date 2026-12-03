# Monthly cost

Estimated from local measurements on 2026-12-02 and 2026-12-03, using Fly prices as researched in the
architecture review (`specs/architecture-review/2-research.md` §6.3, which cites
https://docs.fly.io/about/pricing). Re-check after the first real month: Fly has no spend cap.

## What was measured

All runs used the production images built from this repo, on Docker Desktop (Apple Silicon, the
worker under `linux/amd64` emulation), against a restored copy of the 2026-12-02 catalog
(8,175 volumes).

| What                                                             | Result                                                                                                                                                                                                      |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API image                                                        | 314 MB; 46 MiB resident when idle                                                                                                                                                                           |
| Worker image                                                     | 762 MB (includes chrome-headless-shell 158)                                                                                                                                                                 |
| One full worker run, 1 GB memory cap                             | 236 s wall time, peak 102 MiB. DC sitemap at real size (1,997 series: 1,957 confirmed by ID, 40 queued for review), 50 Apple lookups at 3.5 s spacing, 50 Google lookups at 1 s spacing. No browser needed. |
| Headless Chrome, 30 JavaScript-rendered pages in a row, 1 GB cap | 42 s total including launch; 1.38 s median and 1.47 s p95 per page; peak PSS 332 MB (Chrome plus Node)                                                                                                      |
| Marvel Comics app full listing (live site, 2026-12-03), 1 GB cap | Chrome's renderer killed for memory after 4 minutes, at the cap                                                                                                                                             |
| Marvel Comics app full listing (live site, 2026-12-03), 2 GB cap | 453 s, peak 1.33 GiB, 5,132 series; one page scrolled to the end, so memory grows with the catalog (about 0.24 MiB a series)                                                                                |
| DC Universe Infinite (live site, 2026-12-03)                     | First run 555 s: sitemap (2,058 series) plus 275 series pages at 2 s spacing for series not yet linked. Next run 42 s. No browser.                                                                          |

On 2026-12-02 the sites were played by a local server, so network latency is missing; request
pacing (2 to 3.5 s between requests) dominates the run time anyway. The Marvel listing ran against
the live site.
Rendering was measured on JRC's own React client as a stand-in for a JavaScript-heavy site.
Emulation slows the CPU, not memory, so the timing is pessimistic and the memory is
representative.

## Estimate

Rates: `shared-cpu-1x` costs about $3.69 a month at 512 MB, $6.70 at 1 GB, and $13.39 at 2 GB
(730 hours), that is about $0.0183 an hour at 2 GB, billed only while a machine runs.

| Item                                         | Basis                                                   | USD a month    |
| -------------------------------------------- | ------------------------------------------------------- | -------------- |
| `jrc-api`, 512 MB, always on                 | Idle at 46 MiB                                          | 3.69           |
| `jrc-worker`, 2 GB, hourly runs              | About 236 s a run × 730 runs ≈ 48 hours                 | 0.88           |
| Marvel listing, weekly                       | About 8 minutes × 4.3 runs ≈ 0.6 hours                  | 0.01           |
| Browser pages (once a browser source exists) | 3.4 s a page with pacing; 4,000 pages a month ≈ 4 hours | 0.04           |
| Worker disk while stopped                    | 762 MB image (rate unverified)                          | About 0.11     |
| Route 53, S3, CloudFront, Fly outbound data  | Hosting design                                          | About 1.60     |
| Failure-log pages in S3 (45-day expiry)      | A few MB                                                | Under 0.05     |
| Atlas M0, GitHub Actions                     | Free tiers                                              | 0              |
| **Total**                                    |                                                         | **About 6.35** |

What moves it:

- Lookup sources are paced by the service's rate limit, not CPU: each one's `perRun` × its request
  spacing is most of a run. Two lookups at 50 volumes a run cycle the catalog weekly; doubling
  `perRun` adds about $0.40.
- A worker that never stops costs $13.39 by itself. The 55-minute exit and `--restart no` guard it;
  `/health/jobs` shows when a source stops succeeding.
- The worker is 2 GB because the Marvel listing needs it: at 1 GB Chrome is killed partway (see
  above). 2 GB holds about 8,000 Marvel series, and the app lists 5,132. Without that source, 1 GB
  would do and save about $0.45.
- An accidental second API machine adds $3.69.
