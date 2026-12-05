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
deployment_output="$(npx vercel@latest deploy --prebuilt --prod --yes --token="$VERCEL_TOKEN")"
printf '%s\n' "$deployment_output"

production_url="$(printf '%s\n' "$deployment_output" | grep -Eo 'https://[[:alnum:].-]+\.vercel\.app' | tail -n 1 || true)"
if [[ -n "$production_url" ]]; then
  printf 'Production URL: %s\n' "$production_url"
  if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
    printf '## Production deployment\n\nFrontend: [%s](%s)\n' "$production_url" "$production_url" >> "$GITHUB_STEP_SUMMARY"
  fi
fi
