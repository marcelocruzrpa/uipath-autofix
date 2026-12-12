#!/usr/bin/env bash
# Stop paying for Claude when a repository already got many new threads today.
#   env:   GH_TOKEN, MAX_PER_DAY (0 = no limit), and GH_REPO or a git remote in cwd
#   GITHUB_OUTPUT: limited=true|false
#
# A run that diagnoses a new fault always ends in a new PR or issue with the uipath-autofix
# label, so counting those needs no permission beyond the ones triage already has. The
# duplicate check handles the same fault repeating; this handles many different ones.
# Fails closed: when the count is unknown, the run stops.
set -uo pipefail
MAX="${MAX_PER_DAY:-20}"
[[ "$MAX" =~ ^[0-9]+$ ]] || { echo "::error::max_per_day is not a number"; exit 1; }
emit() { [[ -n "${GITHUB_OUTPUT:-}" ]] && echo "limited=$1" >> "$GITHUB_OUTPUT"; echo "limited=$1"; }
if (( MAX == 0 )); then emit false; exit 0; fi

since="$(node -e 'console.log(new Date(Date.now() - 864e5).toISOString())')"
if ! rows="$(gh api --paginate "repos/{owner}/{repo}/issues?state=all&labels=uipath-autofix&since=${since}&per_page=100" \
  --jq ".[] | select(.created_at >= \"${since}\") | .number")"; then
  echo "::error::Could not count today's threads, so the daily limit cannot be checked"
  emit true; exit 0
fi
count="$(grep -c . <<< "$rows" || true)"
if (( count >= MAX )); then
  msg="Daily limit reached: $count new pull requests and issues in the last 24 hours (max_per_day is $MAX). Claude was not started."
  echo "::warning::$msg"
  [[ -n "${GITHUB_STEP_SUMMARY:-}" ]] && echo "⏸️ $msg" >> "$GITHUB_STEP_SUMMARY"
  emit true; exit 0
fi
emit false
