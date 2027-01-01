#!/usr/bin/env bash
# Sync a patch into Farhan-L4h/kinosave without temporary upload URLs.
#
# How it works:
#   1. This script uploads the patch as .sync/patch.diff in one commit.
#      The file starts with a sync id and the commit message, then the diff.
#   2. The sync-patch workflow applies the patch, runs unit tests,
#      commits the result, and removes .sync/patch.diff again.
#   3. The workflow itself is permanent and stays in .github/workflows/sync-patch.yml.
#   4. Each run appends one line to .sync/sync-status.log (success/failure).
#
# Usage:
#   scripts/sync-patch.sh <patch-file> [commit-message]
#
# Environment:
#   GITHUB_TOKEN or GH_TOKEN  GitHub token with contents:write (required)
#   SYNC_REPO                 default: Farhan-L4h/kinosave
#   SYNC_BRANCH               default: main
set -euo pipefail

if [ $# -lt 1 ]; then
  echo "usage: $0 <patch-file> [commit-message]" >&2
  exit 2
fi

patch_file="$1"
message="${2:-chore: sync patch}"
message="$(printf '%s' "$message" | tr '\r\n' '  ')"
repo="${SYNC_REPO:-Farhan-L4h/kinosave}"
branch="${SYNC_BRANCH:-main}"
token="${GITHUB_TOKEN:-${GH_TOKEN:-}}"

if [ ! -f "$patch_file" ]; then
  echo "patch file not found: $patch_file" >&2
  exit 1
fi
if [ -z "$token" ]; then
  echo "set GITHUB_TOKEN (or GH_TOKEN) first" >&2
  exit 1
fi
if ! command -v node >/dev/null 2>&1; then
  echo "node is required" >&2
  exit 1
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

{
  printf '# sync-id: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%S.%NZ)"
  printf '# message: %s\n' "$message"
  printf '\n'
  cat "$patch_file"
} > "$tmp/patch.diff"

path=".sync/patch.diff"
api="https://api.github.com/repos/$repo/contents/$path"

sha="$(curl -fsSL \
  -H "Authorization: Bearer $token" \
  -H "Accept: application/vnd.github+json" \
  "$api?ref=$branch" 2>/dev/null \
  | grep -o '"sha"[[:space:]]*:[[:space:]]*"[^"]*"' \
  | head -n1 \
  | sed -E 's/.*"([0-9a-f]{40})".*/\1/' || true)"

node -e '
const fs = require("fs");
const [contentFile, sha, branch] = process.argv.slice(1);
const body = {
  message: "sync: upload patch",
  content: fs.readFileSync(contentFile, "utf8").trimEnd() + "\n",
  branch,
};
if (sha) body.sha = sha;
process.stdout.write(JSON.stringify(body));
' "$tmp/patch.diff" "$sha" "$branch" > "$tmp/body.json"

curl -fsSL -X PUT \
  -H "Authorization: Bearer $token" \
  -H "Accept: application/vnd.github+json" \
  -H "Content-Type: application/json" \
  --data-binary @"$tmp/body.json" \
  "$api" > /dev/null

echo "Patch uploaded to $repo:$branch ($path)."
echo "The sync-patch workflow will apply it, run unit tests, commit, and remove the patch file."
