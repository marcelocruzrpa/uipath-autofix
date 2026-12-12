#!/usr/bin/env bash
# Apply the fix to a clean checkout and run UiPath's own check on every project it touches.
#   usage: studio-check.sh <patch> <report>      cwd = the repository
#   env:   TOOLKIT_DIR, PROTECTED_PATHS, RPA_ON_ANY_OS (tests only)
#   GITHUB_OUTPUT: result=passed|failed|skipped
#
# - RPA projects are built (analyze, then pack). `uip rpa` downloads a headless Studio, so no
#   Studio installation is needed, but it needs a Windows runner.
# - Agents and flows are validated. A project can carry validation errors and still run, so
#   the original is validated too and only errors that the fix adds count.
# `skipped` means that no changed file belongs to a UiPath project.
set -uo pipefail
PATCH="${1:?usage: studio-check.sh <patch> <report>}"
REPORT="${2:?usage: studio-check.sh <patch> <report>}"
: "${TOOLKIT_DIR:?}"
OUT="$(mktemp -d)"
: > "$REPORT"

finish() {
  [[ -n "${GITHUB_OUTPUT:-}" ]] && echo "result=$1" >> "$GITHUB_OUTPUT"
  if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
    { echo "### Project check: $1"; echo '```'; tr -d '`' < "$REPORT"; echo '```'; } >> "$GITHUB_STEP_SUMMARY"
  fi
  cat "$REPORT"; echo "result=$1"
  exit 0
}

if ! bash "$TOOLKIT_DIR/scripts/stage-patch.sh" "$PATCH" >> "$REPORT" 2>&1; then finish failed; fi
projects="$(node "$TOOLKIT_DIR/scripts/projects.mjs" --staged)" || { echo "could not list the changed projects" >> "$REPORT"; finish failed; }
# stage-patch.sh writes to the index only; the checks need the files.
git reset -q
if ! git worktree add -q --detach "$OUT/base" HEAD >> "$REPORT" 2>&1; then finish failed; fi
if ! git apply -- "$PATCH" >> "$REPORT" 2>&1; then finish failed; fi
: > "$REPORT"
if [[ -z "$projects" ]]; then
  echo "No changed file belongs to a UiPath project, so there is nothing to check." >> "$REPORT"
  finish skipped
fi

# validate <kind> <folder> <output prefix>: the result of the project's validator.
validate() {
  local kind="$1" dir="$2" out="$3" flag=()
  echo "[]" > "$out-tokens.json"
  [[ -d "$dir" ]] || { echo '{"Result":"Success"}' > "$out.json"; return; }   # added by the fix
  case "$kind" in
    flow) uip maestro flow validate "$dir" --output json > "$out.json" 2> "$out.log" < /dev/null ;;
    agent|inline-agent)
      [[ "$kind" == inline-agent ]] && flag=(--inline-in-flow)
      node "$TOOLKIT_DIR/scripts/agent-tokens.mjs" "$dir" > "$out-tokens.json"
      uip agent validate "$dir" "${flag[@]}" --output json > "$out.json" 2> "$out.log" < /dev/null
      # An agent of an older version is refused before anything else is looked at. Both
      # checkouts are thrown away, so refreshing them in place is safe.
      if grep -q '"AgentValidationOutdated"' "$out.json"; then
        uip agent refresh "$dir" "${flag[@]}" --output json > "$out.json" 2> "$out.log" < /dev/null \
          && uip agent validate "$dir" "${flag[@]}" --output json > "$out.json" 2> "$out.log" < /dev/null
      fi ;;
  esac
}

result=passed
n=0
while IFS=$'\t' read -r kind root; do
  n=$((n + 1))
  case "$kind" in
    rpa)
      if [[ "$(uname -s)" != MINGW* && "$(uname -s)" != MSYS* && "${RPA_ON_ANY_OS:-}" != 1 ]]; then
        echo "$root: an RPA project can only be built on Windows, and this runner is not." >> "$REPORT"; result=failed; continue
      fi
      # Packing into the project folder is refused by uip, so the package goes to a temp folder.
      uip rpa analyze "$root" --output json > "$OUT/$n-analyze.json" 2> "$OUT/$n-analyze.log" < /dev/null
      analyze=$?
      uip rpa pack "$root" "$OUT/$n-pack" --package-version 0.0.0-autofix --output json > "$OUT/$n-pack.json" 2> "$OUT/$n-pack.log" < /dev/null
      pack=$?
      node "$TOOLKIT_DIR/scripts/studio-verdict.mjs" rpa "$root" "$analyze" "$OUT/$n-analyze.json" "$pack" "$OUT/$n-pack.json" >> "$REPORT" || result=failed ;;
    agent|inline-agent|flow)
      validate "$kind" "$OUT/base/$root" "$OUT/$n-before"
      validate "$kind" "$root" "$OUT/$n-after"
      node "$TOOLKIT_DIR/scripts/studio-verdict.mjs" "$kind" "$root" "$OUT/$n-before" "$OUT/$n-after" >> "$REPORT" || result=failed ;;
    *)
      echo "$root: there is no check for this type of project, so a fix cannot be proposed." >> "$REPORT"; result=failed ;;
  esac
done <<< "$projects"
finish "$result"
