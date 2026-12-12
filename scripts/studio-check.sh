#!/usr/bin/env bash
# Apply the fix to a clean checkout and build every UiPath project it touches.
#   usage: studio-check.sh <patch> <report>      cwd = the repository
#   env:   TOOLKIT_DIR, PROTECTED_PATHS
#   GITHUB_OUTPUT: result=passed|failed|skipped
#
# `uip rpa` downloads a headless Studio, so no Studio installation is needed, but a Windows
# project needs a Windows runner. `skipped` means that no changed file belongs to a project
# with a project.json (a Maestro flow or an agent): there is nothing for Studio to build.
set -uo pipefail
PATCH="${1:?usage: studio-check.sh <patch> <report>}"
REPORT="${2:?usage: studio-check.sh <patch> <report>}"
: "${TOOLKIT_DIR:?}"
OUT="$(mktemp -d)"
: > "$REPORT"

finish() {
  [[ -n "${GITHUB_OUTPUT:-}" ]] && echo "result=$1" >> "$GITHUB_OUTPUT"
  if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
    { echo "### Studio check: $1"; echo '```'; tr -d '`' < "$REPORT"; echo '```'; } >> "$GITHUB_STEP_SUMMARY"
  fi
  cat "$REPORT"; echo "result=$1"
  exit 0
}

if ! bash "$TOOLKIT_DIR/scripts/stage-patch.sh" "$PATCH" >> "$REPORT" 2>&1; then finish failed; fi
roots="$(node "$TOOLKIT_DIR/scripts/project-roots.mjs")" || { echo "could not list the changed projects" >> "$REPORT"; finish failed; }
# stage-patch.sh writes to the index only; the build needs the files.
git reset -q
if ! git apply -- "$PATCH" >> "$REPORT" 2>&1; then finish failed; fi
: > "$REPORT"
if [[ -z "$roots" ]]; then
  echo "No changed file belongs to a project with a project.json, so there is nothing to build." >> "$REPORT"
  finish skipped
fi

result=passed
n=0
while IFS= read -r root; do
  n=$((n + 1))
  # Packing into the project folder is refused by uip, so the package goes to a temp folder.
  uip rpa analyze "$root" --output json > "$OUT/$n-analyze.json" 2> "$OUT/$n-analyze.log" < /dev/null
  analyze=$?
  uip rpa pack "$root" "$OUT/$n-pack" --package-version 0.0.0-autofix --output json > "$OUT/$n-pack.json" 2> "$OUT/$n-pack.log" < /dev/null
  pack=$?
  node "$TOOLKIT_DIR/scripts/studio-verdict.mjs" "$root" "$analyze" "$OUT/$n-analyze.json" "$pack" "$OUT/$n-pack.json" >> "$REPORT" || result=failed
done <<< "$roots"
finish "$result"
