#!/usr/bin/env bash
# Run one headless Claude Code phase inside the project checkout (cwd).
#   usage: run-claude.sh diagnose|fix|repair
#   env:   TOOLKIT_DIR, MODEL, MAX_TURNS, BUDGET_USD, JOB_KEY, PROCESS_KEY, MODE,
#          ANTHROPIC_API_KEY; optional EFFORT, PROTECTED_PATHS (one per line) and
#          UIPATH_ACCESS=false when uip is not logged in
# EFFORT is optional because a run of the v2.0.0 workflow sets none but checks out the toolkit
# at `v2`: such a run (one in progress when `v2` moves, or a re-run of a failed job) then works
# at Claude Code's own default effort, as it did before.
# Writes .autofix/<phase>-run.json (full CLI result) and .autofix/<phase>.json (structured
# output), and sets GITHUB_OUTPUT fix_ready=true|false after diagnose.
set -uo pipefail

PHASE="${1:?usage: run-claude.sh diagnose|fix|repair}"
: "${TOOLKIT_DIR:?}" "${MODEL:?}" "${MAX_TURNS:?}" "${BUDGET_USD:?}" "${JOB_KEY:?}" "${PROCESS_KEY:?}"
export DISABLE_AUTOUPDATER=1
# Keep credentials (ANTHROPIC_API_KEY and the like) out of the environment of the Bash
# commands the model runs; Claude Code keeps its own key for API calls. Setting the
# variable to 0 hands the key to every one of those commands: see docs/SETUP.md first.
export CLAUDE_CODE_SUBPROCESS_ENV_SCRUB="${CLAUDE_CODE_SUBPROCESS_ENV_SCRUB:-1}"
mkdir -p .autofix

# No phase reads the saved uip login or another process's environment. These rules stop the
# built-in file tools; they are not an OS sandbox. What bounds the uip token is its
# read-only scopes (and the workflow deletes it before the fix phase), the env scrub above
# keeps the API key out of Bash, and everything published is redacted on the way out.
DENIED=("Read(~/.uipath/.auth)" "Read(~/.uipath/profiles/**)" "Read(//proc/**)")
# Edit(...) rules cover every file-editing tool; Write(...) is listed too so the intent
# survives a change in how Claude Code groups them.
deny_writes() { local p; for p in "$@"; do DENIED+=("Edit($p)" "Write($p)"); done; }
# What scripts/check-staged.mjs refuses to publish, so the model hears "no" at the edit
# instead of producing a patch that is rejected later. That check stays the authority.
# That check refuses every dot-folder but UiPath's own. A rule that general would also stop the
# diagnosis from writing to .local/, so the usual ones are named.
PROTECTED=("./.git/**" "./.github/**" "./.autofix/**" "./.claude/**" "./.cursor/**" "./.vscode/**" "./.devcontainer/**"
  "./.agents/**" "./.codex/**" "./.gemini/**" "./.windsurf/**" "./.idea/**")
# The files that check refuses at any depth (PROTECTED_FILES), as they are usually spelled.
for name in .mcp.json CLAUDE.md CLAUDE.local.md AGENTS.md GEMINI.md NuGet.Config nuget.config setup.py sitecustomize.py usercustomize.py; do
  PROTECTED+=("./$name" "./**/$name")
done
# The project's own list, for example a folder that holds test data.
while IFS= read -r path; do
  path="${path%$'\r'}"; path="${path#./}"; path="${path#/}"; path="${path%/}"
  [[ -n "${path// }" ]] && PROTECTED+=("./$path" "./$path/**")
done <<< "${PROTECTED_PATHS:-}"

if [[ "${UIPATH_ACCESS:-true}" == "true" ]]; then
  UIPATH_STATUS="\`uip\` is logged in with read-only scopes, so you can fetch evidence that is missing."
else
  UIPATH_STATUS="\`uip\` is **not** logged in on this run, so no Orchestrator query works. The only runtime evidence is \`caller-evidence.json\` and \`context.json\` in the raw captures directory: the error and the log tail sent by the flow. Do not try to log in. Base the diagnosis on those and on the project source, and lower the confidence if they do not single out one cause."
fi
export UIPATH_STATUS

case "$PHASE" in
  diagnose)
    # Investigation: read anything, write only under .local/, and run only the uip command
    # families the uipath-troubleshoot skill documents for job faults. uip as a whole also
    # installs packages and runs local code, and a wildcard on find, grep or jq reaches
    # past reading (`find -exec`), so the built-in Grep, Glob and Read tools stand in for
    # them. tee and mkdir are what the skill uses to save raw captures.
    ALLOWED=(Skill Read Glob Grep TaskCreate TaskUpdate TaskList Agent
      "Edit(./.local/**)" "Write(./.local/**)"
      "Bash(uip or *)" "Bash(uip traces spans get *)"
      "Bash(tee .local/investigations/*)" "Bash(tee -a .local/investigations/*)"
      "Bash(mkdir -p .local/investigations*)")
    # --export has a quota of 100 a day. It and the options after it write a file to any path, and the
    # next steps run scripts and programs with the API key in their environment.
    DENIED+=("Bash(uip login *)" "Bash(uip logout *)" "Bash(git *)" "Bash(uip or * --export*)"
      "Bash(uip * --destination*)" "Bash(uip * -d*)" "Bash(uip * --output-dir*)" "Bash(uip * --log-file*)"
      # These two take the path in --output as well, which every command has for its format.
      "Bash(uip or *attachments*download*)" "Bash(uip or *healing-data*)"
      # tee and mkdir take more than one path, and the allow rules above only look at the first.
      # Claude Code refuses a path outside the checkout by itself, and applies the Edit rules below
      # to these commands too. These rules keep the rest of the checkout out of reach as well.
      "Bash(tee .local/investigations/* *)" "Bash(tee -a .local/investigations/* *)"
      "Bash(mkdir -p .local/investigations* *)" "Bash(tee *..*)" "Bash(mkdir *..*)")
    deny_writes "${PROTECTED[@]}"
    SCHEMA="$TOOLKIT_DIR/schemas/diagnosis.schema.json"
    ;;
  fix|repair)
    # Apply the approved diagnosis, or correct a fix that did not build: edit project source only. The rules are scoped to the
    # checkout because a bare Edit would also reach the toolkit scripts that run next.
    ALLOWED=(Skill Read Glob Grep "Edit(./**)" "Write(./**)" TaskCreate TaskUpdate TaskList)
    DENIED+=("Bash")
    deny_writes "${PROTECTED[@]}" "./.local/**"
    SCHEMA="$TOOLKIT_DIR/schemas/fix.schema.json"
    ;;
  *) echo "unknown phase: $PHASE"; exit 2 ;;
esac

# One text for all phases, so the diagnosis proposes only what the fix phase can do.
PROJECT_RULES="$(cat "$TOOLKIT_DIR/prompts/project-rules.md")"
export PROJECT_RULES
PROMPT="$(node "$TOOLKIT_DIR/scripts/render-prompt.mjs" "$TOOLKIT_DIR/prompts/$PHASE.md")"

# The next steps run these scripts with the API key, so nothing may change them while the model
# works, whatever a command of its allowlist can write. Writable again afterwards: the runner has
# to clean up.
trap 'chmod -R u+w "$TOOLKIT_DIR"' EXIT
chmod -R a-w "$TOOLKIT_DIR" || echo "::warning::The toolkit could not be made read-only for this phase"

# --setting-sources user: the skills plugin is enabled in the runner's user settings. The
# project repository's own .claude/settings files are left out, so nothing committed there
# can add to the allowlist above.
echo "::group::claude $PHASE (model=$MODEL, effort=${EFFORT:-default}, max_turns=$MAX_TURNS, budget=\$$BUDGET_USD)"
claude -p "$PROMPT" \
  --model "$MODEL" \
  ${EFFORT:+--effort "$EFFORT"} \
  --max-turns "$MAX_TURNS" \
  --max-budget-usd "$BUDGET_USD" \
  --permission-mode dontAsk \
  --setting-sources user \
  --append-system-prompt-file "$TOOLKIT_DIR/prompts/ci-context.md" \
  --json-schema "$(cat "$SCHEMA")" \
  --output-format json \
  --allowedTools "${ALLOWED[@]}" \
  --disallowedTools "${DENIED[@]}" \
  > ".autofix/$PHASE-run.json"
rc=$?
echo "::endgroup::"

# Extract structured output + bookkeeping; tolerate a failed/partial run.
node -e '
  const fs = require("fs");
  const [phase, rc, mode] = process.argv.slice(1);
  let run = {};
  try { run = JSON.parse(fs.readFileSync(`.autofix/${phase}-run.json`, "utf8")); } catch {}
  const out = run.structured_output ?? null;
  if (out) fs.writeFileSync(`.autofix/${phase}.json`, JSON.stringify(out, null, 2) + "\n");
  const denials = run.permission_denials ?? [];
  console.log(`claude ${phase}: exit=${rc} subtype=${run.subtype ?? "?"} turns=${run.num_turns ?? "?"} cost=$${(run.total_cost_usd ?? 0).toFixed(3)} structured=${!!out} denials=${denials.length}`);
  // An API failure (a rejected key, no credit) ends as subtype "success" with is_error set.
  if (run.is_error) console.log(`::error title=Claude could not finish (${phase})::${String(run.result ?? run.subtype ?? "unknown error").replace(/\s+/g, " ").slice(0, 300)}`);
  for (const d of denials.slice(0, 20)) console.log(`::notice::permission denied: ${d.tool_name} ${JSON.stringify(d.tool_input ?? {}).slice(0, 200)}`);
  if (phase === "diagnose" && process.env.GITHUB_OUTPUT) {
    const ready = mode === "fix" && !!out && out.is_code_fix === true && out.confidence !== "low" && (out.proposed_changes ?? []).length > 0;
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `fix_ready=${ready}\ndiagnosed=${!!out}\n`);
  }
' "$PHASE" "$rc" "${MODE:-investigate}"

# A failed run is reported (publish opens an issue), not fatal to the job.
exit 0
