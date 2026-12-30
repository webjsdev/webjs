#!/usr/bin/env bash
# Purge the webjs.dev Cloudflare cache by hand (#1593). The automatic purge is
# the last step of `.github/workflows/deploy.yml`, which deploys every push to
# main to Pilots and purges once the new release is live (#1706). This is the
# manual tool, for a purge that has to happen again.
#
#   scripts/purge-cdn.sh            # wait for origin/main's Deploy run, then purge
#   scripts/purge-cdn.sh <sha>      # wait for that commit's Deploy run
#   scripts/purge-cdn.sh --now      # purge without waiting for a deploy
#   scripts/purge-cdn.sh --dry-run  # report the Deploy run's state, purge nothing
#
# Why it waits: the edge caches the website with a long TTL. A purge before
# the new release is live re-caches the OLD bytes, and a purge for a deploy
# that failed or never ran costs a cold cache for nothing. So it asks GitHub
# for the Deploy run of the commit and purges only once that run succeeded,
# then compares the edge's ETag with the origin's.
#
# Credentials, never printed: CLOUDFLARE_API_TOKEN (Zone / Cache Purge on
# webjs.dev) from the environment. The run lookup goes through `gh api`.
set -euo pipefail

ZONE_ID=46692b879a06f3a6a987b99915560393
REPO=webjsdev/webjs
WORKFLOW=deploy.yml
ORIGIN=https://webjs.pilotrun.app
WAIT_BUDGET="${WAIT_BUDGET:-900}"

now=0 dry=0 sha=""
for a in "$@"; do
  case "$a" in
    --now) now=1 ;;
    --dry-run) dry=1 ;;
    -h|--help) sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) sha="$a" ;;
  esac
done

if [ -z "${CLOUDFLARE_API_TOKEN:-}" ] && [ "$dry" = 0 ]; then
  echo "purge-cdn: CLOUDFLARE_API_TOKEN is not set (a token scoped to Zone / Cache Purge on webjs.dev)" >&2
  exit 1
fi

if [ "$now" = 0 ]; then
  if [ -z "$sha" ]; then
    git fetch -q origin main
    sha="$(git rev-parse origin/main)"
  fi
  command -v gh >/dev/null || { echo "purge-cdn: gh is not installed; install it or pass --now" >&2; exit 1; }

  echo "purge-cdn: waiting for the Deploy run of ${sha:0:12} (up to $(( WAIT_BUDGET / 60 ))m)"
  deadline=$(( $(date +%s) + WAIT_BUDGET ))
  answered=0
  while :; do
    if [ "$(date +%s)" -ge "$deadline" ]; then
      [ "$answered" = 1 ] || { echo "purge-cdn: GitHub never answered; check 'gh auth status'" >&2; exit 1; }
      echo "purge-cdn: no finished Deploy run for ${sha:0:12} in time; not purging (re-run later, or --now)"
      exit 0
    fi
    # REST, not the `gh run` porcelain: see .claude/gh-budget.md.
    if state=$(gh api "repos/${REPO}/actions/workflows/${WORKFLOW}/runs?head_sha=${sha}&per_page=1" \
        --jq '.workflow_runs[0] | if . == null then "none" else "\(.status) \(.conclusion // "")" end' 2>/dev/null); then
      answered=1
      case "$state" in
        "completed success") echo "purge-cdn: the Deploy run succeeded; purging"; break ;;
        completed*) echo "purge-cdn: the Deploy run ended ${state#completed }; no new bytes at the origin, not purging"; exit 0 ;;
        none) echo "  no Deploy run recorded for this commit yet" ;;
        *) echo "  Deploy run ${state}" ;;
      esac
    else
      echo "  GitHub not answering cleanly yet"
    fi
    sleep 15
  done
fi

if [ "$dry" = 1 ]; then echo "purge-cdn: --dry-run, not purging"; exit 0; fi

response=$(curl --fail-with-body -sS -X POST \
  "https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/purge_cache" \
  -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" \
  -H "Content-Type: application/json" \
  --data '{"purge_everything":true}')
if [ "$(printf '%s' "$response" | jq -r '.success' 2>/dev/null || echo false)" != true ]; then
  echo "purge-cdn: Cloudflare rejected the purge:" >&2
  printf '%s' "$response" | jq -c '.errors' >&2 || true
  exit 1
fi
echo "purge-cdn: cache purged for webjs.dev"

sleep 20
# A GET, not a HEAD: the server answers a HEAD with the ETag of an empty body,
# and Cloudflare turns a HEAD into a GET before it caches.
etag_of() { curl -fsS -o /dev/null -D - --max-time 20 "$1" 2>/dev/null | tr -d '\r' | awk 'tolower($1)=="etag:"{print $2}' || true; }
o=$(etag_of "$ORIGIN/tailwind.css"); e=$(etag_of "https://webjs.dev/tailwind.css")
if [ -z "$o" ] || [ -z "$e" ]; then
  echo "purge-cdn: could not compare ETags (inconclusive; the purge itself succeeded)"
elif [ "$o" != "$e" ]; then
  echo "purge-cdn: edge and origin ETags still differ for /tailwind.css (a slow pop, or re-run)"
else
  echo "purge-cdn: the edge matches the origin"
fi
