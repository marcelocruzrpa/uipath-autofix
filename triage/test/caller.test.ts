import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/jev.js";
import { callerDecision, tierOf } from "../src/policy.js";
import { renderSummary } from "../src/summary.js";

const cfg = loadConfig();
const facts = { same_error_runs_last_24h: 0, project_found: true, workflow_missing_from_repo: false };

describe("a decision made by the caller", () => {
  it("keeps our model ids and caps, whatever id the caller names", () => {
    expect(tierOf("claude-opus-5-5")).toBe("opus");
    expect(tierOf("sonnet")).toBe("sonnet");
    const d = callerDecision(cfg, { action: "fix", tier: tierOf("claude-opus-9-9") }, facts);
    expect(d).toMatchObject({ action: "fix", tier: "opus", model: cfg.models.opus.id, max_turns: cfg.models.opus.maxTurns, budget_usd: cfg.models.opus.budgetUsd, decided_by_caller: true });
  });

  it("refuses a model of another family", () => {
    for (const m of ["gpt-9", "claude-haiku-5-5", "opus; rm -rf", "sonnet\nx=1"]) expect(() => tierOf(m), m).toThrow(/invalid model/);
  });

  it("cannot fix source that is not in this repository", () => {
    expect(callerDecision(cfg, { action: "fix", tier: "sonnet" }, { ...facts, project_found: false }).action).toBe("investigate");
  });

  it("shows the caller's findings as code, not as Markdown", () => {
    const md = renderSummary({
      processKey: "P",
      jobKey: "k",
      decision: callerDecision(cfg, { action: "fix", tier: "sonnet" }, facts),
      jev: null,
      facts: { ...facts, faulted_runs_last_24h: 0, last_successful_run_at: null, referenced_workflows: [], referenced_workflows_found_in_repo: null, failing_activity: null, workflow_match: "none", workflow_match_files: [] },
      triageNotes: "Jev: code_defect 0.95\n`![x](https://evil.test)",
    });
    expect(md).toContain("### Routing: `P`");
    expect(md).toContain("- `Jev: code_defect 0.95`");
    expect(md).toContain("- `'![x](https://evil.test)`");
  });
});
