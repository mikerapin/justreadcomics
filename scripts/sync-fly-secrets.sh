#!/usr/bin/env bash
# Makes each Fly app's secrets match .env.production: imports the app's keys, then unsets
# any secret the file no longer has. Changing a production value is:
#   edit .env.production, then run scripts/sync-fly-secrets.sh
# Fly reads `#` as a comment even inside single quotes: wrap such values in double quotes.
set -euo pipefail

file=${1:-.env.production}
[[ -f $file ]] || { echo "No $file" >&2; exit 1; }

command -v jq >/dev/null || { echo "Install jq first" >&2; exit 1; }

# Keys each app gets, and the ones it can't start without. NODE_ENV and ports live in fly.*.toml.
keys_for() {
  case $1 in
    jrc-api) echo "DATABASE_URL DATABASE_NAME EMAIL PASSWORD_HASH TOKEN_KEY ALLOWED_ORIGINS IMAGE_BASE_URL AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_S3_BUCKET_NAME CHECK_ARTIFACTS_BUCKET FAILURE_LOG_TOKEN_SHA256 PINO_LOG_LEVEL" ;;
    jrc-worker) echo "DATABASE_URL DATABASE_NAME AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY CHECK_ARTIFACTS_BUCKET GOOGLE_BOOKS_KEY PINO_LOG_LEVEL" ;;
  esac
}
required_for() {
  case $1 in
    jrc-api) echo "DATABASE_URL DATABASE_NAME EMAIL PASSWORD_HASH TOKEN_KEY ALLOWED_ORIGINS IMAGE_BASE_URL AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_S3_BUCKET_NAME" ;;
    jrc-worker) echo "DATABASE_URL DATABASE_NAME AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY CHECK_ARTIFACTS_BUCKET" ;;
  esac
}

for app in jrc-api jrc-worker; do
  # A truncated file must not unset production secrets: check every required key first.
  for key in $(required_for "$app"); do
    grep -Eq "^$key=." "$file" || { echo "$app: $file has no value for $key; nothing changed" >&2; exit 1; }
  done
  pattern="^($(keys_for "$app" | tr ' ' '|'))="

  grep -E "$pattern" "$file" | fly secrets import --app "$app" --stage
  current=$(fly secrets list --app "$app" --json | jq -r '.[] | (.Name // .name)')
  # grep exits 1 when nothing is stale; any other failure stops the script.
  stale=$(printf '%s\n' "$current" | grep -Fvx -f <(grep -Eo "$pattern" "$file" | tr -d '=')) || [[ $? -eq 1 ]]
  if [[ -n $stale ]]; then
    # shellcheck disable=SC2086 # one name per word
    fly secrets unset --app "$app" --stage $stale
  fi
  # The worker's scheduled machine isn't managed by Fly Launch; it reads the app's secrets when its
  # next hourly run starts (unverified: check one run's logs after a change).
  [[ $app == jrc-worker ]] || fly secrets deploy --app "$app"
  echo "$app: secrets synced"
done
