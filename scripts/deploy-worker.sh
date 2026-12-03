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
# 2 GB: the Marvel Comics app listing peaks at 1.33 GiB in Chrome (docs/costs.md). Set on update
# too, so an existing machine follows this script. --restart no: a failed run waits for the next
# hour instead of looping.
size=(--vm-cpu-kind shared --vm-cpus 1 --vm-memory 2048)
if [[ -z $id ]]; then
  $fly machine run "$image" --app "$app" --region iad --schedule hourly --restart no "${size[@]}"
else
  $fly machine update "$id" --app "$app" --image "$image" --schedule hourly --restart no "${size[@]}" --yes
fi
echo "$app: scheduled machine runs $image hourly"
