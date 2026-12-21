#!/usr/bin/env bash
# Apply the fix to a clean checkout and run UiPath's own check on every project it touches.
#   usage: studio-check.sh <patch> <report>      cwd = the repository
#   env:   TOOLKIT_DIR, PROTECTED_PATHS, RPA_ON_ANY_OS (tests only)
#   GITHUB_OUTPUT: result=passed|failed|skipped|unsupported
#
# - RPA projects are built (analyze, then pack). `uip rpa` downloads a headless Studio, so no
#   Studio installation is needed, but it needs a Windows runner.
# - Every other kind is validated.
# - A project can carry analyzer or validation errors and still run, so the original is checked
#   too and only errors that the fix adds count.
# `skipped` means that no changed file belongs to a UiPath project. `unsupported` means that the
# fix changes a project of a type that has no check here: no repair can make that pass.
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

# targets <kind> <folder>: what the validator is run on, relative to the folder. An agent and a
# flow are validated as a whole, the others file by file.
targets() {
  case "$1" in
    bpmn) (cd "$2" && compgen -G '*.bpmn' | LC_ALL=C sort) ;;
    case) (cd "$2" && compgen -G 'caseplan.case' || compgen -G 'caseplan.json') ;;
    api)  (cd "$2" && node -e 'const f = JSON.parse(require("fs").readFileSync("project.uiproj", "utf8").replace(/^\uFEFF/, "")).MainFile; console.log(f || "Workflow.json")') ;;
    *)    echo . ;;
  esac
}

# validate <kind> <folder or file> <output prefix>: the result of the project's validator.
validate() {
  local kind="$1" path="$2" out="$3" flag=()
  echo "[]" > "$out-extra.json"
  [[ -e "$path" ]] || { echo '{"Result":"Success"}' > "$out.json"; return; }   # added by the fix
  node "$TOOLKIT_DIR/scripts/extra-checks.mjs" "$kind" "$path" > "$out-extra.json"
  case "$kind" in
    flow) uip maestro flow validate "$path" --output json > "$out.json" 2> "$out.log" < /dev/null ;;
    bpmn) uip maestro bpmn validate "$path" --output json > "$out.json" 2> "$out.log" < /dev/null ;;
    case) uip maestro case validate "$path" --output json > "$out.json" 2> "$out.log" < /dev/null ;;
    python) node "$TOOLKIT_DIR/scripts/python-check.mjs" "$path" > "$out.json" 2> "$out.log" < /dev/null ;;
    api)  uip api-workflow validate "$path" --output json > "$out.json" 2> "$out.log" < /dev/null ;;
    agent|inline-agent)
      [[ "$kind" == inline-agent ]] && flag=(--inline-in-flow)
      uip agent validate "$path" "${flag[@]}" --output json > "$out.json" 2> "$out.log" < /dev/null
      # An agent of an older version is refused before anything else is looked at. Both
      # checkouts are thrown away, so refreshing them in place is safe.
      if grep -q '"AgentValidationOutdated"' "$out.json"; then
        uip agent refresh "$path" "${flag[@]}" --output json > "$out.json" 2> "$out.log" < /dev/null \
          && uip agent validate "$path" "${flag[@]}" --output json > "$out.json" 2> "$out.log" < /dev/null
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
      # The original is analyzed only when the fixed project has errors: most projects have none,
      # and the analysis takes time.
      base=()
      if grep -qiE '"Level"[[:space:]]*:[[:space:]]*"(error|critical)"' "$OUT/$n-analyze.json"; then
        uip rpa analyze "$OUT/base/$root" --output json > "$OUT/$n-base.json" 2> "$OUT/$n-base.log" < /dev/null
        base=("$OUT/$n-base.json")
      fi
      # Pack would run the analyzer again and fail on errors that were there before the fix, which
      # the verdict lets through: analyze above has judged the project already.
      mkdir -p "$OUT/$n-pack"
      uip rpa pack "$root" "$OUT/$n-pack" --skip-analyze --package-version 0.0.0-autofix --output json > "$OUT/$n-pack.json" 2> "$OUT/$n-pack.log" < /dev/null
      pack=$?
      node "$TOOLKIT_DIR/scripts/studio-verdict.mjs" rpa "$root" "$analyze" "$OUT/$n-analyze.json" "$pack" "$OUT/$n-pack.json" "${base[@]}" >> "$REPORT" || result=failed ;;
    agent|inline-agent|flow|bpmn|case|api|python)
      files="$(targets "$kind" "$root")"
      if [[ -z "$files" ]]; then echo "$root ($kind): the project file is missing." >> "$REPORT"; result=failed; continue; fi
      while IFS= read -r file; do
        n=$((n + 1))
        path="$root"; [[ "$file" == . ]] || path="$root/$file"
        validate "$kind" "$OUT/base/$path" "$OUT/$n-before"
        validate "$kind" "$path" "$OUT/$n-after"
        node "$TOOLKIT_DIR/scripts/studio-verdict.mjs" "$kind" "$path" "$OUT/$n-before" "$OUT/$n-after" >> "$REPORT" || result=failed
      done <<< "$files" ;;
    *)
      echo "$root: there is no check for this type of project, so a fix cannot be proposed." >> "$REPORT"; unsupported=true ;;
  esac
done <<< "$projects"
if [[ "${unsupported:-}" == true ]]; then finish unsupported; fi
finish "$result"
