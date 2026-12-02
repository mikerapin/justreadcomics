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
3. Deploy: `fly deploy -c fly.api.toml`. Fly waits for `/health` to pass.
4. Check: `https://api.justreadcomics.com/health` returns `{"db":"up"}`.
5. Continuous deploys: in GitHub, set the repository variables `DEPLOY_ENABLED=true`,
   `AWS_DEPLOY_ROLE_ARN`, and `CLOUDFRONT_DISTRIBUTION_ID`, and the secret `FLY_API_TOKEN`
   (`fly tokens create deploy -a jrc-api`). The role uses `infra/aws/github-deploy-trust.json` and
   `infra/aws/github-deploy-policy.json`. After that, merging to `main` deploys.
6. App upload credentials: an IAM user with `infra/aws/app-uploads-policy.json`; its keys go in
   `.env.production`.

## When something's down

- `fly status -a jrc-api` and `fly logs -a jrc-api`. Logs are JSON lines.
- `/health` returns 503 when the database is unreachable. The API also exits if it can't reach the
  database at startup, so a bad `DATABASE_URL` shows up as a failed deploy, not a silent outage.
- Roll back the API: `fly releases -a jrc-api`, then `fly deploy -c fly.api.toml --image <previous image>`.
