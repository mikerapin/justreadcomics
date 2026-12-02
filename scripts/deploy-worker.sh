#!/usr/bin/env bash
# Builds the worker image and points the hourly scheduled machine at it, creating the machine on
# first deploy. Scheduled machines aren't managed by `fly deploy`, so this does both steps.
set -euo pipefail
# CI installs `flyctl`; locally `fly` and `flyctl` are the same binary.
fly=${FLY:-flyctl}
app=jrc-worker
sha=${GIT_SHA:-$(git rev-parse --short HEAD)}
image="registry.fly.io/$app:$sha"

$fly deploy -c fly.worker.toml --build-only --push --image-label "$sha" --build-arg GIT_SHA="$sha"

id=$($fly machine list --app "$app" --json | jq -r '.[0].id // empty')
if [[ -z $id ]]; then
  # 1 GB fits one chrome-headless-shell with headroom (docs/costs.md). --restart no: a failed run
  # waits for the next hour instead of looping.
  $fly machine run "$image" --app "$app" --region iad --schedule hourly --restart no \
    --vm-cpu-kind shared --vm-cpus 1 --vm-memory 1024
else
  $fly machine update "$id" --app "$app" --image "$image" --schedule hourly --restart no --yes
fi
echo "$app: scheduled machine runs $image hourly"
