import type { Decision } from "./decision.js";
import type { FaultFacts } from "./facts.js";

/** A value that came from robot logs, kept on one line and inside its code span. */
const span = (s: string, max = 120) => `\`${s.replace(/`/g, "'").replace(/\s+/g, " ").trim().slice(0, max) || "?"}\``;

/** Markdown report, written to $GITHUB_STEP_SUMMARY and embedded in PR and issue bodies. */
export function renderSummary(args: { processKey: string; jobKey: string; decision: Decision; facts: FaultFacts; triageNotes?: string }): string {
  const { decision: d, facts } = args;
  const lines = [
    `### Triage: \`${args.processKey}\``,
    "",
    `${d.action === "fix" ? "🛠️ **fix**: diagnose and propose a PR" : "🔎 **investigate**: diagnosis only (opens an issue)"}, using **${d.tier}** (\`${d.model}\`, ${d.effort} effort, ≤${d.max_turns} turns, ≤$${d.budget_usd})`,
    "",
    `- Job: \`${args.jobKey}\``,
  ];
  if (d.changed_because) lines.push(`- ⚠️ The flow asked for a fix, but ${d.changed_because}.`);
  for (const note of (args.triageNotes ?? "").split(/\r?\n/).filter((n) => n.trim()).slice(0, 10)) lines.push(`- ${span(note, 400)}`);
  lines.push(
    `- History: ${facts.same_error_runs_last_24h} earlier runs with the same error and ${facts.faulted_runs_last_24h} faulted runs in 24h; last success ${facts.last_successful_run_at ?? "unknown"}`,
  );
  if (facts.referenced_workflows.length)
    lines.push(`- Referenced workflows: ${facts.referenced_workflows.map((v) => span(v)).join(", ")}${facts.referenced_workflows_found_in_repo === false ? " (⚠️ not found in this repo)" : ""}`);
  if (facts.failing_activity && facts.workflow_match !== "none") {
    const files = facts.workflow_match_files.map((v) => span(v)).join(", ");
    lines.push(
      facts.workflow_match === "unique"
        ? `- Failing activity: ${span(facts.failing_activity)}, found in ${files}`
        : `- Failing activity: ${span(facts.failing_activity)}, a name used in several workflows (${files})`,
    );
  }
  lines.push("");
  return lines.join("\n");
}
