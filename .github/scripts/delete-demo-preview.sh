#!/usr/bin/env bash
# Deletes the Demo preview pr-$PR. Run from demo/, whose wrangler.jsonc names the Worker.
set -euo pipefail

if [ -z "${PR:-}" ]; then
  echo "PR must be non-empty" >&2
  exit 1
fi

if output=$(npx wrangler preview delete --name "pr-$PR" --skip-confirmation 2>&1); then
  echo "$output"
# A PR whose Opal CI never passed has no preview, and Cloudflare answers that one
# with code 10025, "Preview not found". Any other failure leaves a preview up.
elif grep -q '\[code: 10025\]' <<< "$output"; then
  echo "pr-$PR has no preview to delete"
else
  echo "$output" >&2
  exit 1
fi
