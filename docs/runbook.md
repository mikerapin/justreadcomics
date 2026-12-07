# Runbook

Everything production runs on is defined in this repo. To rebuild from nothing, follow
"Rebuild production" top to bottom. Mike holds the production accounts and `.env.production`.

## Config

- One env file per environment at the repo root: `.env.development` and `.env.production`, both
  gitignored. `.env.example` lists every key.
- Processes load `<repo root>/.env.<NODE_ENV>` at startup and exit naming any required key that's
  missing. Values already in the environment win, so containers take everything from the host.
- To change a production value (a password, for example): edit `.env.production`, then run
  `scripts/sync-fly-secrets.sh`. That's the only copy; Fly gets it from there.
- Generate the admin password hash with
  `PASSWORD=<pw> npx ts-node packages/server/scripts/hash-password.ts`.

## Run locally

1. Build shared packages once: `npm ci && npm run common`.
2. Start everything: `npm run start:dev` (needs `.env.development`), or run the production images
   with `docker compose up --build`, which uses a local Mongo container.
3. Check: `http://localhost:8090/health` returns `{"db":"up"}`.

## Rebuild production

Prerequisites: `fly auth login`, the `jrc-admin` AWS CLI profile, an Atlas database user, and
`.env.production`.

1. Fly apps and certificate: `scripts/fly-bootstrap.sh`. Add the DNS records it prints in Route 53.
2. Secrets: `scripts/sync-fly-secrets.sh`.
3. Deploy: `fly deploy -c fly.api.toml` (Fly waits for `/health` to pass), then
   `scripts/deploy-worker.sh`, which builds the worker image and creates or updates its hourly
   scheduled machine.
4. Check: `https://api.justreadcomics.com/health` returns `{"db":"up"}`.
5. Continuous deploys: in GitHub, set the repository variables `DEPLOY_ENABLED=true`,
   `AWS_DEPLOY_ROLE_ARN`, and `CLOUDFRONT_DISTRIBUTION_ID`, and the secret `FLY_API_TOKEN`
   (`fly tokens create deploy -a jrc-api`). The role uses `infra/aws/github-deploy-trust.json` and
   `infra/aws/github-deploy-policy.json`. After that, merging to `main` deploys.
6. App upload credentials: an IAM user with `infra/aws/app-uploads-policy.json`, after replacing
   `REPLACE_WITH_AWS_S3_BUCKET_NAME` with the bucket `IMAGE_BASE_URL` serves. Its keys go in
   `.env.production`.

## The worker

`packages/worker` collects availability. Each run (hourly, on a Fly scheduled machine) does every
source that's due, writes one `checks` row per attempt, and exits within 55 minutes.

- Sources live in `packages/worker/src/sources/`: catalog sources list a service's whole catalog
  (the DC sitemap) and lookup sources search one volume at a time (Apple Books, Google Play
  Books). Availability changes only after a clean check; a failed check never edits it.
- Uncertain matches go to the admin review queue instead of the site.
- Run once locally: `docker compose --profile worker run --rm worker`. Run once in production:
  `fly machine start <id> -a jrc-worker` (`fly machine list -a jrc-worker` shows the ID).
- `https://api.justreadcomics.com/health/jobs` returns 503 when a source hasn't succeeded in two of
  its intervals plus an hour, with each source's last error.
- A site that blocks a source two runs in a row pauses it: the job gets `pausedAt` and
  `pausedReason`, the worker skips it, and `/health/jobs` keeps reporting it as failing. An API
  source (Apple Books, Google Play Books) backs off for its full interval after a block, such as a
  spent daily quota, but is never paused. Check
  `robots.txt` and the site's terms first, then un-pause in the `jobs` collection of the
  `DATABASE_NAME` database (`jrc`):
  `db.jobs.updateOne({ _id: '<source>' }, { $unset: { pausedAt: '', pausedReason: '', blockedRuns: '', lastError: '' } })`.
- A catalog listing more than 10% smaller than the last good one fails the run. After three runs
  in a row at about the new size, the worker accepts it and starts retiring what the listing
  leaves out. To accept sooner, set `stats.listed` on that job to the new size.
- Every request identifies itself as `JustReadComicsBot` with a link to the site, honors
  robots.txt Crawl-delay, and paces itself per host. A source can opt out of robots.txt Disallow
  rules with `respectRobots: false` (the API sources do). Blocks are recorded, never worked
  around.
- Costs: `docs/costs.md`.
- Failures and how they get fixed: `docs/failure-review.md`.

## When something's down

- `fly status -a jrc-api` and `fly logs -a jrc-api`. Logs are JSON lines.
- `/health` returns 503 when the database is unreachable. The API also exits if it can't reach the
  database at startup, so a bad `DATABASE_URL` shows up as a failed deploy, not a silent outage.
- Roll back the API: `fly releases -a jrc-api`, then `fly deploy -c fly.api.toml --image <previous image>`.

## Migrate the 2023 catalog (once)

`packages/worker/src/migrate.ts` copies database `justreadcomics` (the 2023 shape) into
`DATABASE_NAME` (normally `jrc`) in the new shape. It never writes the source. The API reads only
the new shape, so rolling back means redeploying the previous release and pointing
`DATABASE_NAME` back at `justreadcomics`.

The script loads `.env.<NODE_ENV>` like everything else, so `NODE_ENV` picks the database server:
`NODE_ENV=production` reads `.env.production` (Atlas), anything else `.env.development`.

1. Dry run, which validates every document and prints counts:
   `npm run build && NODE_ENV=production DATABASE_NAME=jrc npm run migrate -w @justreadcomics/worker`
2. Write into the empty target: add `-- --write`. Rerunning needs `-- --write --replace`, which
   swaps in a fresh `volumes` collection and leaves checks and the review queue alone.
3. Deploy the API with `DATABASE_NAME=jrc` (edit `.env.production`, then
   `scripts/sync-fly-secrets.sh`).
4. Expected counts from the 2026-12-02 dump: 8,175 volumes; 8,195 links, of which 6,218 become
   publisher pages (Marvel Unlimited and Image), 1,957 hidden DC Universe Infinite leads, 10 hidden
   Kindle leads, and 10 dropped for having no URL; 1,964 covers kept.

The 2023 links are leads, not availability: readers see a service only after a check confirms it.
