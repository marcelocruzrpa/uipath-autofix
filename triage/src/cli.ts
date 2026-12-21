#!/usr/bin/env node
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { type Decision, decide, loadModels, parseAction, tierOf } from "./decision.js";
import { loadEvidence, scanRepo } from "./evidence.js";
import { deriveFacts, faultInfo } from "./facts.js";
import { faultSignature } from "./signature.js";
import { renderSummary } from "./summary.js";

const USAGE = `triage --evidence <raw dir> --project <repo dir> --action fix|investigate --model sonnet|opus [--project-kinds <kind,...>] [--out decision.json]
triage --evidence <raw dir> --print-signature`;

/** GitHub Actions output: single-line values only, which is all we emit. */
function writeOutputs(d: Decision, signature: string, decisionSha256: string) {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return;
  const kv: Record<string, string | number> = {
    action: d.action,
    tier: d.tier,
    model: d.model,
    effort: d.effort,
    max_turns: d.max_turns,
    budget_usd: d.budget_usd,
    signature,
    // `publish` compares this with the decision.json it downloads: job outputs do not pass
    // through the job that hosts the model, the artifact directory does.
    decision_sha256: decisionSha256,
  };
  appendFileSync(file, Object.entries(kv).map(([k, v]) => `${k}=${v}\n`).join(""));
}

function main() {
  const { values } = parseArgs({
    options: {
      evidence: { type: "string" },
      project: { type: "string" },
      action: { type: "string" },
      model: { type: "string" },
      "project-kinds": { type: "string" },
      out: { type: "string" },
      "print-signature": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help || !values.evidence) {
    console.error(USAGE);
    process.exit(values.help ? 0 : 2);
  }

  const evidence = loadEvidence(values.evidence);
  const { context } = evidence;
  // gather-evidence.sh asks for this before it removes argument values, so that the signature
  // always comes from the original error text.
  if (values["print-signature"]) {
    process.stdout.write(faultSignature(context.process_key, faultInfo(evidence)));
    return;
  }

  // From scripts/projects.mjs, which decides which kinds have a check. One kind per line or comma.
  const kinds = values["project-kinds"]?.split(/[\s,]+/).filter(Boolean);
  const facts = { ...deriveFacts(evidence, scanRepo(values.project), new Date()), ...(kinds ? { project_kinds: [...new Set(kinds)].sort() } : {}) };
  const decision = decide({ action: parseAction(values.action), tier: tierOf(values.model) }, facts, loadModels());
  // The thread lookup and the PR/issue marker depend on the signature.
  const signature = context.signature ?? "";
  if (!/^[0-9a-f]{12}$/.test(signature)) throw new Error("context.json has no fault signature");

  const summary = renderSummary({ processKey: context.process_key, jobKey: context.job_key, decision, facts, triageNotes: context.triage_notes });
  const body = `${JSON.stringify({ decided_at: new Date().toISOString(), context, signature, decision, facts, summary_md: summary }, null, 2)}\n`;
  if (values.out) {
    mkdirSync(dirname(values.out), { recursive: true });
    writeFileSync(values.out, body);
  }
  writeOutputs(decision, signature, createHash("sha256").update(body).digest("hex"));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  console.log(decision.reason);
}

try {
  main();
} catch (e) {
  console.error(e instanceof Error ? (e.stack ?? e.message) : e);
  process.exit(1);
}
