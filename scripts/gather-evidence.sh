#!/usr/bin/env bash
# Pre-fetch the faulted job's evidence with read-only uip calls.
#   usage: gather-evidence.sh <out_dir>        (normally <project>/.local/investigations/raw)
#   env:   JOB_KEY, PROCESS_KEY (required); FAULT_INFO, FAULT_SIGNATURE, FAULT_ROBOT,
#          FOLDER_ID, ORCHESTRATOR_URL (optional, from the webhook payload)
#          LOG_TAIL, TRIAGE_NOTES, DECIDED_ACTION (optional, from a caller that triaged the
#          fault itself); UIPATH_ACCESS=false when there is no UiPath login to read with;
#          QUEUE_EVIDENCE=true to add the queue items the job was working on
#
# Files are verbatim `--output json` captures named after the command, which is the
# layout the uipath-troubleshoot skill reuses instead of re-fetching. 7 API calls per
# fault (10 with queue evidence), well inside the 100 req/min tenant budget; never uses
# `logs --export` (100/day). Personal data is removed from every file before this ends.
set -uo pipefail

OUT="${1:?usage: gather-evidence.sh <out_dir>}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${JOB_KEY:?JOB_KEY is required}"
: "${PROCESS_KEY:?PROCESS_KEY is required}"

# Values originate from the webhook: validate shape before they reach any command.
if [[ ! "$JOB_KEY" =~ ^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$ ]]; then
  echo "::error::JOB_KEY is not a GUID"; exit 1
fi
# Letters and digits of any script ("Faturação" is a valid process name), plus space, dot,
# underscore and hyphen. Checked in node: a bash character class depends on the locale.
if ! node -e 'process.exit(/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,127}$/u.test(process.env.PROCESS_KEY ?? "") ? 0 : 1)'; then
  echo "::error::PROCESS_KEY has unexpected characters"; exit 1
fi

mkdir -p "$OUT"

# context.json is written by node from env, so free-text fields never pass through the shell.
node -e '
  const e = process.env, out = {
    job_key: e.JOB_KEY, process_key: e.PROCESS_KEY,
    signature: e.FAULT_SIGNATURE || undefined, info: e.FAULT_INFO || undefined,
    robot: e.FAULT_ROBOT || undefined, folder_id: e.FOLDER_ID ? Number(e.FOLDER_ID) : undefined,
    orchestrator_url: e.ORCHESTRATOR_URL || undefined, triage_notes: e.TRIAGE_NOTES || undefined,
  };
  require("fs").writeFileSync(process.argv[1], JSON.stringify(out, null, 2) + "\n");
' "$OUT/context.json"

# What the caller already knows about the fault. It is the only evidence when the job
# cannot be read, and a cross-check when it can.
if [[ -n "${LOG_TAIL:-}" || -n "${DECIDED_ACTION:-}" ]]; then
  node -e '
    const e = process.env;
    require("fs").writeFileSync(process.argv[1], JSON.stringify({ error: e.FAULT_INFO || null, log_tail: e.LOG_TAIL || null }, null, 2) + "\n");
  ' "$OUT/caller-evidence.json"
fi

# Runs last on every path: compute the signature from the original error text (the Worker
# hashes that too), then remove personal data from all captures.
finish() {
  if [[ -z "${FAULT_SIGNATURE:-}" && -n "${TRIAGE_CLI:-}" ]]; then
    SIG="$(node "$TRIAGE_CLI" --evidence "$OUT" --print-signature)" node -e '
      const fs = require("fs"), f = process.argv[1], c = JSON.parse(fs.readFileSync(f, "utf8"));
      if (/^[0-9a-f]{12}$/.test(process.env.SIG)) fs.writeFileSync(f, JSON.stringify({ ...c, signature: process.env.SIG }, null, 2) + "\n");
    ' "$OUT/context.json"
  fi
  if ! node "$HERE/scrub-evidence.mjs" "$OUT"; then
    rm -rf "$OUT"   # unredacted captures must not reach the artifact upload
    echo "::error::The evidence could not be redacted, so it was deleted"; exit 1
  fi
}

# A caller that triaged the fault sent its error text with it, and that is enough to go on.
caller_has_evidence() { [[ -n "${DECIDED_ACTION:-}" && -n "${FAULT_INFO:-}" ]]; }

if [[ "${UIPATH_ACCESS:-true}" != "true" ]]; then
  if ! caller_has_evidence; then
    finish
    echo "::error::There is no UiPath login (UIPATH_CLIENT_ID, UIPATH_CLIENT_SECRET, UIPATH_TENANT), and the caller sent no decision with the error text"; exit 1
  fi
  echo "::notice::No UiPath login is configured, so the diagnosis uses only the error and logs the caller sent"
  finish; exit 0
fi

failures=0
cap() {
  local name="$1"; shift
  if uip "$@" --output json > "$OUT/$name.json" 2> "$OUT/$name.stderr"; then
    rm -f "$OUT/$name.stderr"
    echo "captured $name.json"
  else
    failures=$((failures + 1))
    echo "::warning::'uip $*' failed; see $name.stderr (treated as an evidence gap)"
    # uip prints its error envelope ({Result, Message, Instructions}) on stdout, so keep it
    # with the stderr: it is the only record of why the call failed.
    cat "$OUT/$name.json" >> "$OUT/$name.stderr" 2>/dev/null || true
    rm -f "$OUT/$name.json"
  fi
}

SINCE="$(node -e 'console.log(new Date(Date.now() - 24 * 3600e3).toISOString())')"

# --no-download: `jobs get` otherwise saves the job's OutputFile into the current directory.
cap jobs-get             or jobs get "$JOB_KEY" --no-download
# --level is an exact match, so Error does not include Fatal. Rows carry only Level,
# TimeStamp and Message: the CLI does not return the workflow file name.
cap jobs-logs-error      or jobs logs "$JOB_KEY" --level Error --limit 50
cap jobs-logs-fatal      or jobs logs "$JOB_KEY" --level Fatal --limit 20
cap jobs-logs            or jobs logs "$JOB_KEY" --limit 200
cap jobs-history         or jobs history "$JOB_KEY"

# --process-name filters on the process (release) name, which is not always the package id
# the webhook sends as PROCESS_KEY: a process can be renamed. The job record has the name.
PROCESS_NAME="$(node -e '
  try {
    const j = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    const name = (j.Data ?? j).ReleaseName;
    if (typeof name === "string" && name.length <= 256 && !/[\u0000-\u001f]/.test(name)) process.stdout.write(name);
  } catch {}
' "$OUT/jobs-get.json" 2>/dev/null)"
NAME_FILTER="${PROCESS_NAME:-$PROCESS_KEY}"

# Orchestrator refuses a jobs list across folders from an External Application ("A folder
# is required for this action"), so list in the faulted job's own folder. Without a folder
# key (an older job record), fall back to --all-folders, which works for a user login.
FOLDER_KEY="$(node -e '
  try {
    const j = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    const key = (j.Data ?? j).FolderKey;
    if (typeof key === "string" && /^[0-9a-f-]{36}$/i.test(key)) process.stdout.write(key);
  } catch {}
' "$OUT/jobs-get.json" 2>/dev/null)"
if [[ -n "$FOLDER_KEY" ]]; then SCOPE=(--folder-key "$FOLDER_KEY"); else SCOPE=(--all-folders); fi

# The filter is a "contains" match, so the lists can include similarly named processes.
# Each row carries its process name (ProcessName in the curated output, ReleaseName with
# --all-fields) and triage keeps only the rows of this exact process. The faulted rows
# also carry the folder name, which `jobs get` does not have.
cap jobs-list-faulted    or jobs list "${SCOPE[@]}" --process-name "$NAME_FILTER" --state Faulted \
                            --created-after "$SINCE" --limit 50 --all-fields \
                            --output-filter "[].{Key: Key, State: State, Info: Info, ProcessName: ProcessName, ReleaseName: ReleaseName, Folder: OrganizationUnitFullyQualifiedName, CreationTime: CreationTime, EndTime: EndTime}"
cap jobs-list-successful or jobs list "${SCOPE[@]}" --process-name "$NAME_FILTER" --state Successful \
                            --limit 10 --sort-by "EndTime desc" \
                            --output-filter "[].{Key: Key, State: State, ProcessName: ProcessName, ReleaseName: ReleaseName, CreationTime: CreationTime, EndTime: EndTime}"

# Queue items carry no job key, so they are matched to the job by folder, state and
# processing time (queue-evidence.mjs), which also deletes the raw listings.
if [[ "${QUEUE_EVIDENCE:-false}" == "true" && -n "$FOLDER_KEY" ]]; then
  for status in Failed Abandoned InProgress; do
    cap "queue-candidates-$status" or queue-items list --folder-key "$FOLDER_KEY" --status "$status" --limit 50 --sort-by "Id desc"
  done
  node "$HERE/queue-evidence.mjs" "$OUT" || { rm -f "$OUT"/queue-candidates-*; echo "::warning::queue evidence failed"; }
fi

finish

if [[ ! -f "$OUT/jobs-get.json" ]]; then
  if ! caller_has_evidence; then
    echo "::error::Could not read job $JOB_KEY. Check the External Application's folder access and scopes."
    exit 1
  fi
  echo "::warning::Could not read job $JOB_KEY, so the diagnosis uses the error and logs the caller sent"
fi
echo "evidence: $(ls "$OUT" | tr '\n' ' ') ($failures gaps)"
