#!/usr/bin/env bash
# Open a PR (validated patch in fix mode) or an issue (everything else), or comment on the
# thread that already tracks this fault signature. cwd = project checkout.
#   env: GH_TOKEN, TOOLKIT_DIR, SIGNATURE, JOB_KEY, PROCESS_KEY, ACTION, TIER,
#        HAS_PATCH, VALIDATION, RUN_URL, BASE_BRANCH
#        STUDIO       passed | failed | skipped | unsupported, from the project check; anything
#                     else means it did not finish. Only passed and skipped make a pull request
#        PR_BRANCH    branch name the caller waits for (fix/... or autofix/...); optional
#        DRAFT_PR     true to open pull requests as drafts
#        CLAUDE_RESULT  result of the job that ran Claude; cancelled means it reached its time limit
#        PR_TOKEN     token that may create pull requests where the Actions token may not
#   GITHUB_OUTPUT: result=pr-<n> | issue-<n> | comment-<n> | merged-<n>
#        How the run ended, for the caller that waits for it (the workflow names an artifact
#        after it). Written only once the thread exists: no result means nothing was published.
set -euo pipefail
: "${GH_TOKEN:?}" "${TOOLKIT_DIR:?}" "${JOB_KEY:?}" "${PROCESS_KEY:?}"
SIG="${SIGNATURE:-${JOB_KEY:0:12}}"
export SIGNATURE="$SIG"
AF=.autofix
mkdir -p "$AF"
FIX_ATTEMPTED_LABEL="uipath-autofix:fix-attempted"

summary() { [[ -n "${GITHUB_STEP_SUMMARY:-}" ]] && echo "$1" >> "$GITHUB_STEP_SUMMARY"; echo "$1"; }
render() { node "$TOOLKIT_DIR/scripts/render-body.mjs" "$@"; }

# report <pr|issue|comment|merged> <number, or the URL that ends in it>
report() {
  local num="${2##*/}"
  if [[ ! "$num" =~ ^[0-9]+$ ]]; then echo "::error::no thread number in '$2'"; exit 1; fi
  printf '%s-%s\n' "$1" "$num" > "$AF/result.txt"
  [[ -z "${GITHUB_OUTPUT:-}" ]] || echo "result=$1-$num" >> "$GITHUB_OUTPUT"
}

gh label create uipath-autofix --color 5319e7 --description "Opened by UiPath Autofix" --force >/dev/null
gh label create uipath-autofix:investigate --color fbca04 --description "Diagnosis only, no PR" --force >/dev/null
gh label create "$FIX_ATTEMPTED_LABEL" --color d4c5f9 --description "A fix was already attempted for this issue" --force >/dev/null
labels=(--label uipath-autofix)
if [[ -n "${TIER:-}" ]]; then
  gh label create "model:${TIER}" --color 0e8a16 --description "Claude model chosen by the flow" --force >/dev/null
  labels+=(--label "model:${TIER}")
fi

threads="$(bash "$TOOLKIT_DIR/scripts/find-thread.sh")"
existing_pr="$(sed -n 's/^pr=//p' <<<"$threads")"
existing_issue="$(sed -n 's/^issue=//p' <<<"$threads")"
merged_pr="$(sed -n 's/^merged_pr=//p' <<<"$threads")"

# The claude job is skipped for a fault that is already tracked; its result file tells.
claude_ran=false
if [[ -f "$AF/diagnose-run.json" ]]; then claude_ran=true; fi
# An attempt counts when it gave a diagnosis or cost something. A rejected key, no credit or an
# outage is no attempt: the next fault then tries again.
attempted=false
if [[ "${ACTION:-}" == "fix" && "$claude_ran" == true ]] && { [[ -f "$AF/diagnose.json" ]] || node -e '
  let run = {}; try { run = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); } catch {}
  process.exit(run?.total_cost_usd > 0 ? 0 : 1);' "$AF/diagnose-run.json"; }; then attempted=true; fi
# At the time limit Claude is killed before it can write down what it cost. It would cost the same again.
if [[ "${ACTION:-}" == "fix" && "${CLAUDE_RESULT:-}" == "cancelled" ]]; then claude_ran=true; attempted=true; fi
# Appended to the issue or comment when a validated fix could not become a pull request.
extra_note=""

# comment_on <pr|issue> <number> [render kind] [summary line]
comment_on() {
  local kind="$1" num="$2" as="${3:-comment}"
  render "$as" "$AF" > "$AF/comment.md"
  if [[ -n "$extra_note" ]]; then printf '\n%s\n' "$extra_note" >> "$AF/comment.md"; fi
  gh "$kind" comment "$num" --body-file "$AF/comment.md" >/dev/null
  summary "${4:-↪️ Same fault is already tracked in $kind #$num, so I added a comment.}"
}

# One fix attempt per issue: triage reads this label and does not start another.
mark_fix_attempted() {
  local issue="$1"
  if [[ -n "$issue" && "$attempted" == true ]]; then
    gh issue edit "$issue" --add-label "$FIX_ATTEMPTED_LABEL" >/dev/null || true
  fi
}

# own_pr <branch> [commit]: the URL of the open pull request from this branch of this repository,
# with this commit at its head. --head compares only the name, which a fork can use as well.
own_pr() {
  gh pr list --head "$1" --state open --json url,isCrossRepository,headRefOid \
    --jq "[.[] | select((.isCrossRepository | not) and (\"${2:-}\" == \"\" or .headRefOid == \"${2:-}\"))][0].url // empty"
}

# created_anyway <branch>: the URL of the pull request for the commit that was just pushed, or an
# error when there is none. gh pr create first opens the pull request and then adds the labels. GitHub
# can fail in between, and then it is open without labels, so find-thread.sh would not see it.
created_anyway() {
  local url try
  url="$(own_pr "$1" "$(git rev-parse HEAD)")" || return 1
  [[ -n "$url" ]] || return 1
  for try in 1 2 3; do
    if gh api "repos/{owner}/{repo}/issues/${url##*/}/labels" -f "labels[]=uipath-autofix" ${TIER:+-f "labels[]=model:${TIER}"} >/dev/null; then echo "$url"; return; fi
    sleep "$((try * ${RETRY_PAUSE:-5}))"
  done
  echo "::warning::pull request $url has no label uipath-autofix: add it, or the next fault gets a second fix" >&2
  echo "$url"
}

# The claude job hosts the model, so its verdict (VALIDATION) is not what decides here.
# This is the only job that can write: it stages the patch it downloaded and judges what
# git actually staged (stage-patch.sh), and leaves it in the index when that passes.
revalidate() {
  bash "$TOOLKIT_DIR/scripts/stage-patch.sh" "$AF/fix.patch" > "$AF/validation.txt" 2>&1
}

# One scrubbed, redacted line for titles and the commit subject; empty without a diagnosis.
title_cause() { render title "$AF"; }

# A caller that waits for the pull request names its branch. Only the prefixes this toolkit
# owns are accepted, because a leftover branch of an earlier run is overwritten.
if [[ -n "${PR_BRANCH:-}" ]]; then
  if [[ ! "$PR_BRANCH" =~ ^(fix|autofix)/[A-Za-z0-9][A-Za-z0-9._/-]{0,150}$ || "$PR_BRANCH" == *..* || "$PR_BRANCH" == *//* || "$PR_BRANCH" == */ ]]; then
    echo "::error::pr_branch must look like fix/<name> or autofix/<name>"; exit 1
  fi
  if [[ -z "$existing_pr" ]]; then
    existing_pr="$(own_pr "$PR_BRANCH")"; existing_pr="${existing_pr##*/}"
  fi
fi

# An open PR already carries a fix for this fault: add to it, whatever this run produced.
if [[ -n "$existing_pr" ]]; then comment_on pr "$existing_pr"; report comment "$existing_pr"; exit 0; fi

if [[ "${ACTION:-}" == "fix" && "${HAS_PATCH:-false}" == "true" && -s "$AF/fix.patch" ]]; then
  if ! revalidate; then
    echo "patch rejected by the publish job:"
    cat "$AF/validation.txt"
  elif [[ "${STUDIO:-}" != "passed" && "${STUDIO:-}" != "skipped" ]]; then
    git reset -q
    echo "no pull request: the project check ended with '${STUDIO:-no result}'"
  else
    [[ "${VALIDATION:-}" == "ok" ]] || echo "note: the claude job reported validation=${VALIDATION:-}, but the patch passed here"
    render pr "$AF" > "$AF/body.md"
    if [[ -n "$existing_issue" ]]; then printf '\nRelated: #%s\n' "$existing_issue" >> "$AF/body.md"; fi

    slug="$(printf '%s' "$PROCESS_KEY" | tr '[:upper:]' '[:lower:]' | tr -cs 'a-z0-9' '-' | sed 's/^-//;s/-$//' | cut -c1-40)"
    # The run attempt keeps a re-run of this job from colliding with the branch it pushed.
    branch="${PR_BRANCH:-autofix/${slug}/${SIG}-${GITHUB_RUN_ID:-local}-${GITHUB_RUN_ATTEMPT:-1}}"
    cause="$(title_cause)"

    git config user.name "github-actions[bot]"
    git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
    git checkout -q -b "$branch"   # carries the staged patch onto the new branch
    # The patch lives in the index only (the worktree still holds the base files), and a
    # plain commit records exactly the index.
    git commit -q -m "fix(${PROCESS_KEY}): ${cause:-autofix for faulted job ${JOB_KEY}}" \
      -m "Faulted job: ${JOB_KEY}" -m "Fault signature: ${SIG}" -m "Model: ${TIER:-?}; run ${RUN_URL:-}"
    # Forced only for a branch the caller named: it has no open pull request (checked above),
    # so what is there is left over from an earlier run for the same job.
    push=(git push -q origin "$branch")
    if [[ -n "${PR_BRANCH:-}" ]]; then push+=(--force); fi
    "${push[@]}"

    draft=()
    if [[ "${DRAFT_PR:-false}" == "true" ]]; then draft=(--draft); fi
    if url="$(GH_TOKEN="${PR_TOKEN:-$GH_TOKEN}" gh pr create --base "${BASE_BRANCH:-main}" --head "$branch" \
      --title "fix(${PROCESS_KEY}): ${cause:-autofix for faulted job}" \
      --body-file "$AF/body.md" "${draft[@]}" "${labels[@]}")" || url="$(created_anyway "$branch")"; then
      summary "🛠️ Opened PR: $url"
      mark_fix_attempted "$existing_issue"
      report pr "$url"
      exit 0
    fi
    # The branch is pushed but the pull request was refused. The usual cause is a
    # repository setting, so the fix is handed over in an issue instead of being lost.
    compare="${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-}/compare/${BASE_BRANCH:-main}...${branch}?expand=1"
    extra_note="$(printf '### A fix is ready, but the pull request could not be opened\nThe patch passed validation and is on branch `%s`: %s\n\nThe usual cause is that *Settings → Actions → General → Allow GitHub Actions to create and approve pull requests* is off. Enable it, then open the pull request from that link.' "$branch" "$compare")"
    echo "::warning::gh pr create failed; the fix is on branch $branch and is reported in an issue"
  fi
fi

# A fix for this fault was merged recently: the fault recurs until the fixed package is deployed.
# Claude was skipped, so only say so. An older issue can still be open, because a merge does not
# close it, but the merged fix is the news.
if [[ -n "$merged_pr" && "$claude_ran" != true ]]; then
  comment_on pr "$merged_pr" comment-merged "↪️ A fix for this fault was merged in pr #$merged_pr, so I added a comment there instead of starting a new diagnosis."
  report merged "$merged_pr"
  exit 0
fi

# No pull request: comment on the issue that already tracks the fault, or open one.
if [[ -n "$existing_issue" ]]; then
  comment_on issue "$existing_issue" comment-issue
  mark_fix_attempted "$existing_issue"
  # A fix attempt that ended here is news for a person, unlike the same fault seen again.
  if [[ "${ACTION:-}" == "fix" && "$claude_ran" == true ]]; then report issue "$existing_issue"; else report comment "$existing_issue"; fi
  exit 0
fi

render issue "$AF" > "$AF/body.md"
if [[ -n "$extra_note" ]]; then printf '\n%s\n' "$extra_note" >> "$AF/body.md"; fi
cause="$(title_cause)"
issue_labels=("${labels[@]}" --label uipath-autofix:investigate)
if [[ "$attempted" == true ]]; then issue_labels+=(--label "$FIX_ATTEMPTED_LABEL"); fi
url="$(gh issue create --title "[autofix] ${PROCESS_KEY}: ${cause:-faulted job ${JOB_KEY}}" \
  --body-file "$AF/body.md" "${issue_labels[@]}")"
summary "🔎 Opened issue: $url"
report issue "$url"
