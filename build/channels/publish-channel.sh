#!/usr/bin/env bash
set -euo pipefail
lane=${1:?release or testing}
package=$(realpath "${2:?assembled output}")
expected=${3:?planned build label}
[[ "$expected" =~ ^[0-9a-f]{7}-[0-9a-f]{7}$ ]]
case "$lane" in
  release) worker=ai-translate-builds; sub=; label=release;;
  testing) worker=ai-translate-testing; sub=/testing; label=testing;;
  *) exit 2;;
esac
jq -e --arg label "$label" --arg build "$expected" '.channel==$label and .build==$build' "$package/site$sub/build.json" >/dev/null
[[ -s "$package/worker.js" ]]
for f in renderer.js renderer.css preload.js patcher.js; do
  [[ -s "$package/site$sub/$expected/$f" ]]
done
for f in ai-translate.user.js ai-translate.meta.js; do [[ -s "$package/site$sub/$f" ]]; done
if [[ "$lane" == release ]]; then
  [[ ! -e "$package/site/testing" ]]
  for f in index.html ait-build.json install.sh install.ps1 LICENSE.txt favicon.svg; do [[ -s "$package/site/$f" ]]; done
  cmp "$package/site/build.json" "$package/site/ait-build.json"
else
  [[ -z "$(find "$package/site" -mindepth 1 -maxdepth 1 ! -name testing -print -quit)" ]]
fi
# Routes are managed in Cloudflare, not rewritten during routine deploys.
if [[ "$lane" == release ]]; then
  compatibility_date=2026-09-22
  asset=''
else
  compatibility_date=2026-12-20
  asset=',"run_worker_first":true'
fi
printf '{"name":"%s","main":"worker.js","compatibility_date":"%s","workers_dev":false,"preview_urls":false,"assets":{"directory":"./site","binding":"ASSETS"%s}}\n' "$worker" "$compatibility_date" "$asset" > "$package/wrangler.json"
cd "$package"
WRANGLER_SEND_METRICS=false npx --yes wrangler@4.176.0 deploy --dry-run --config wrangler.json
if [[ "${PUBLISH_AI_TRANSLATE:-}" != "$lane" ]]; then exit 0; fi
: "${CLOUDFLARE_API_TOKEN:?required}" "${CLOUDFLARE_ACCOUNT_ID:?required}"
WRANGLER_SEND_METRICS=false npx --yes wrangler@4.176.0 deploy --config wrangler.json
