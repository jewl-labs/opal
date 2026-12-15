#!/usr/bin/env bash
set -euo pipefail

case "${PREVIEW_KIND:-}" in
  site|demo) ;;
  *)
    echo "PREVIEW_KIND must be 'site' or 'demo' (got '${PREVIEW_KIND:-}')" >&2
    exit 1
    ;;
esac

if [ -z "${GH_REPO:-}" ] || [ -z "${PR:-}" ] || [ -z "${URL:-}" ]; then
  echo "GH_REPO, PR, and URL must be non-empty" >&2
  exit 1
fi

existing=$(
  gh api --paginate "repos/$GH_REPO/issues/$PR/comments" \
    | jq -s -c '
        flatten
        | map(select(
            .user.login == "github-actions[bot]"
            and (
              ((.body // "") | contains("<!-- opal-pr-preview -->"))
              or ((.body // "") | test("^Preview of the (site|demo): "))
            )
          ))
        | last // empty
      '
)

node_id=""
existing_body=""
if [ -n "$existing" ]; then
  node_id=$(jq -r '.node_id // empty' <<< "$existing")
  existing_body=$(jq -r '.body // ""' <<< "$existing")
fi

body=$(
  jq -nr \
    --arg existing "$existing_body" \
    --arg kind "$PREVIEW_KIND" \
    --arg url "$URL" \
    '
      ($existing | gsub("\r"; "") | split("\n")) as $lines
      | ($lines | map(capture("^Preview of the site: (?<u>\\S+)").u) | last // "") as $prev_site
      | ($lines | map(capture("^Preview of the demo: (?<u>\\S+)").u) | last // "") as $prev_demo
      | (if $kind == "site" then $url else $prev_site end) as $site
      | (if $kind == "demo" then $url else $prev_demo end) as $demo
      | [
          "<!-- opal-pr-preview -->",
          (if $site != "" then "Preview of the site: \($site)" else empty end),
          (if $demo != "" then "Preview of the demo: \($demo)" else empty end)
        ]
      | join("\n")
    '
)

if [ -n "$node_id" ]; then
  gh api graphql \
    -f query='mutation($id: ID!, $body: String!) { updateIssueComment(input: { id: $id, body: $body }) { issueComment { id } } }' \
    -f id="$node_id" \
    -f body="$body" \
    >/dev/null
else
  gh pr comment "$PR" --repo "$GH_REPO" --body "$body"
fi
