#!/usr/bin/env bash
set -euo pipefail

for name in VERCEL_TOKEN VERCEL_ORG_ID VERCEL_PROJECT_ID RENDER_DEPLOY_HOOK_URL; do
  if [[ -z "${!name:-}" ]]; then
    printf 'Missing required environment variable: %s\n' "$name" >&2
    exit 1
  fi
done

root_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
web_dir="$root_dir/apps/web"

curl --fail --silent --show-error --request POST "$RENDER_DEPLOY_HOOK_URL"

cd "$web_dir"
npx vercel@latest link --yes --project="$VERCEL_PROJECT_ID" --token="$VERCEL_TOKEN" --scope="$VERCEL_ORG_ID"
npx vercel@latest pull --yes --environment=production --token="$VERCEL_TOKEN" --scope="$VERCEL_ORG_ID"
npx vercel@latest build --prod --token="$VERCEL_TOKEN"
npx vercel@latest deploy --prebuilt --prod --token="$VERCEL_TOKEN"
