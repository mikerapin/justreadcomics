#!/usr/bin/env bash
# Creates the Fly apps and certificates JRC needs. Safe to rerun: existing pieces are kept.
# Then run scripts/sync-fly-secrets.sh and `fly deploy -c fly.api.toml`.
set -euo pipefail
org=${FLY_ORG:-personal}

ensure_app() {
  fly apps list --json | jq -e --arg a "$1" '.[] | select(.Name == $a or .name == $a)' >/dev/null ||
    fly apps create "$1" --org "$org"
}

ensure_app jrc-api
ensure_app jrc-worker
fly certs show api.justreadcomics.com --app jrc-api >/dev/null 2>&1 ||
  fly certs add api.justreadcomics.com --app jrc-api
echo "Add the DNS records above in Route 53 (zone justreadcomics.com), then: fly certs check api.justreadcomics.com -a jrc-api"
