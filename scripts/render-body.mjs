#!/usr/bin/env node
// Render what is published from the .autofix/ artifacts.
//   usage: render-body.mjs pr|issue|comment|comment-issue|comment-merged|title|diagnosis-summary <autofix_dir>
//     pr, issue, comment   the Markdown body
//     comment-issue        the comment on an open issue, with the reason when this run tried a fix
//     comment-merged       the comment for a fix PR that is already merged
//     title                one plain line for the PR/issue title and the commit subject
//     diagnosis-summary    Markdown for the Actions run summary
//   env:   SIGNATURE, RUN_URL, JOB_KEY, PROCESS_KEY, TIER, CLAUDE_RESULT (cancelled: it reached its
//          time limit), STUDIO
//          (passed | failed | skipped | unsupported: the project check's result, from the job output)
//
// decision.json is written by the triage job and is printed as trusted Markdown: the
// workflow verifies its hash before this script runs (accept-artifacts.sh). Every other
// file passed through the job that hosts the model, so each of their fields is scrubbed
// and nothing is assumed about its type.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { code, list, num, obj, redact, text, titleLine } from "./lib/scrub.mjs";

const [, , kind, dir = ".autofix"] = process.argv;
const read = (f) => {
  const p = join(dir, f);
  if (!existsSync(p)) return null;
  try {
    return f.endsWith(".json") ? JSON.parse(readFileSync(p, "utf8")) : readFileSync(p, "utf8");
  } catch {
    return null;
  }
};

const triage = obj(read("decision.json"));
const dx = obj(read("diagnose.json"));
const dxRun = obj(read("diagnose-run.json"));
const fix = obj(read("fix.json"));
const fixRun = obj(read("fix-run.json"));
const repair = obj(read("repair.json"));
const repairRun = obj(read("repair-run.json"));
const validation = read("validation.txt");
// The report quotes compiler messages about code the model wrote, so it is scrubbed too.
const studioReport = read("studio.txt");
const e = process.env;
const sig = e.SIGNATURE || "";
const job = `\`${e.JOB_KEY}\``;
const decision = obj(triage?.decision);
const emit = (s) => process.stdout.write(redact(s));

if (kind === "title") {
  // Empty when there is no diagnosis: the caller then falls back to the job key.
  emit(titleLine(dx?.root_cause));
  process.exit(0);
}

if (kind === "diagnosis-summary") {
  if (dx) {
    const tier = e.TIER ? ` (${code(e.TIER)})` : "";
    emit(`### Claude diagnosis${tier}\n\n**${text(dx.confidence)}** · code fix: **${dx.is_code_fix === true}**\n\n${text(dx.root_cause)}\n`);
  }
  process.exit(0);
}

const lines = [];
const out = (s = "") => lines.push(s);
const fenced = (s) => {
  out("```");
  // File names and messages in here come from the patch, so keep them from closing the fence.
  out(text(s.trim().slice(0, 3000)).replace(/`/g, "'"));
  out("```");
};
const refusal = dxRun?.is_error === true && typeof dxRun.result === "string" ? dxRun.result.trim().slice(0, 300) : "";
const noDiagnosis = refusal
  ? `Claude could not run: \`${code(refusal)}\``
  : "Claude did not return a structured diagnosis (turn, budget or time limit, or an error). See the run log.";
const timedOut = e.CLAUDE_RESULT === "cancelled";
function whyNoPullRequest() {
  const rejected = typeof validation === "string" && /rejected|not well-formed|invalid JSON|not allowed/.test(validation);
  if (rejected) {
    out("### Why there is no PR");
    out("A fix was attempted but failed validation:");
    fenced(validation);
    out();
  } else if (fix && e.STUDIO !== "passed" && e.STUDIO !== "skipped") {
    out("### Why there is no PR");
    if (e.STUDIO === "failed") {
      out(`A fix was written${repair ? " and repaired once" : ""}, but the project does not pass UiPath's check with it:`);
      fenced(typeof studioReport === "string" && studioReport.trim() ? studioReport : "(no report: see the run log)");
    } else if (e.STUDIO === "unsupported") {
      out("A fix was written, but it changes a type of project that this Action cannot check, so it is not proposed:");
      fenced(typeof studioReport === "string" && studioReport.trim() ? studioReport : "(no report: see the run log)");
    } else {
      out("A fix was written, but the project check did not finish, so nobody knows whether it works. See the run log.");
    }
    out(`The patch is in the run's \`${repair ? "autofix-repaired" : "autofix"}\` artifact (\`fix.patch\`).`);
    out();
  } else if (dx && !fix && (fixRun || (timedOut && dx.is_code_fix === true)) && e.STUDIO !== "passed" && e.STUDIO !== "skipped") {
    out("### Why there is no PR");
    out("Claude did not finish the fix (turn, budget or time limit, or an error). See the run log.");
    out();
  }
}

if (kind === "comment" || kind === "comment-issue" || kind === "comment-merged") {
  if (kind !== "comment-merged") {
    out(`🔁 **Seen again:** job ${job} faulted with the same error signature \`${sig}\`.`);
  } else {
    // On a fix PR that is already merged: the fault recurs until the fixed package is deployed.
    out(`🔁 **Seen again after this fix was merged:** job ${job} faulted with the same error signature \`${sig}\`.`);
    out("Check that the package built from this fix is published and deployed to the folder that runs the process. No new diagnosis was started.");
  }
  if (decision) out(`Decision: ${text(decision.reason)}`);
  if (dx?.root_cause) out(`Latest diagnosis (${text(dx.confidence)}): ${text(dx.root_cause)}`);
  out(`Run: ${e.RUN_URL}`);
  if (kind === "comment-issue") {
    // Without a run of Claude this is only the same fault again.
    if (!dx && (timedOut || existsSync(join(dir, "diagnose-run.json")))) out(noDiagnosis);
    out();
    whyNoPullRequest();
  }
  emit(lines.join("\n").trimEnd() + "\n");
  process.exit(0);
}

out(`<!-- autofix-signature: ${sig} -->`);
out(
  kind === "pr"
    ? "## 🤖 Proposed fix for a faulted UiPath job"
    : "## 🔎 Investigation of a faulted UiPath job",
);
out();
out(`- **Process:** \`${e.PROCESS_KEY}\` · **Job:** ${job} · **Fault signature:** \`${sig}\``);
out(`- **Run:** ${e.RUN_URL}`);
out();

if (dx) {
  out(`### Root cause (confidence: ${text(dx.confidence)})`);
  out(text(dx.root_cause));
  if (dx.cause_quote) out(`\n> ${text(dx.cause_quote)}${dx.playbook ? `\n> (playbook: \`${code(dx.playbook)}\`)` : ""}`);
  out();
  const evidence = list(dx.evidence);
  if (evidence.length) {
    out("### Evidence");
    for (const ev of evidence) out(`- \`${code(ev.source)}\`: ${text(ev.datum)}`);
    out();
  }
  const changes = list(dx.proposed_changes);
  if (changes.length) {
    out(kind === "pr" ? "### Changes in this PR" : "### Proposed source changes (not applied)");
    for (const c of changes) out(`- \`${code(c.file)}\`: ${text(c.change)}${c.rationale ? `. _${text(c.rationale)}_` : ""}`);
    out();
  }
  const actions = list(dx.non_code_actions);
  if (actions.length) {
    out("### Recommended operational actions");
    for (const a of actions) out(`- ${text(a)}`);
    out();
  }
  if (dx.summary_md) {
    out("<details><summary>Full diagnosis</summary>");
    out();
    out(text(dx.summary_md));
    out();
    out("</details>");
    out();
  }
  const unverified = list(dx.unverified_observations);
  if (unverified.length) {
    out("<details><summary>Unverified observations (not part of the fix)</summary>");
    out();
    for (const o of unverified) out(`- ${text(o)}`);
    out("</details>");
    out();
  }
} else {
  out("### ⚠️ No diagnosis was produced");
  out(noDiagnosis);
  out();
}

if (kind === "pr" && fix) {
  out("### Applied");
  out(text(fix.summary));
  for (const c of list(fix.caveats)) out(`- ⚠️ ${text(c)}`);
  out();
}
if (kind === "pr" && repair) {
  out("### Repaired once");
  out("The first version of this fix did not pass the project check.");
  out(text(repair.summary));
  for (const c of list(repair.caveats)) out(`- ⚠️ ${text(c)}`);
  out();
}
if (kind === "pr") {
  out("### Project check");
  if (e.STUDIO === "passed") out("✅ UiPath's own check passed.");
  else out("⚠️ Not checked: no changed file belongs to a UiPath project.");
  if (e.STUDIO === "passed" && typeof studioReport === "string" && studioReport.trim()) fenced(studioReport);
  out();
}
if (kind === "issue") whyNoPullRequest();

if (typeof triage?.summary_md === "string") {
  out("---");
  out(triage.summary_md.replace(/^### /m, "#### "));
}

const runs = [
  ["diagnose", dxRun],
  ["fix", fixRun],
  ["repair", repairRun],
].filter(([, r]) => r);
if (runs.length) {
  out("#### Claude Code cost");
  out("| Phase | Model | Turns | Cost |");
  out("|---|---|---|---|");
  let total = 0;
  for (const [phase, r] of runs) {
    const cost = num(r.total_cost_usd) ?? 0;
    total += cost;
    out(`| ${phase} | \`${code(decision?.model)}\` | ${num(r.num_turns) ?? "?"} | $${cost.toFixed(3)} |`);
  }
  out(`| **total** | | | **$${total.toFixed(3)}** |`);
  out();
}

out(
  kind === "pr"
    ? `_This PR was generated automatically from Orchestrator evidence. ${e.STUDIO === "passed" ? "It passed the project check, but CI never ran it: judge the behaviour before merging." : "It was not checked in CI, so validate it before merging."}_`
    : "_Opened automatically by UiPath Autofix. No source change was proposed as a PR._",
);
emit(lines.join("\n") + "\n");
