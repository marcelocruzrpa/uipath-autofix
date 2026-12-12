import { describe, expect, it } from "vitest";
import { decide, loadModels } from "../src/decision.js";
import type { FaultFacts } from "../src/facts.js";
import { renderSummary } from "../src/summary.js";

const FACTS: FaultFacts = {
  faulted_runs_last_24h: 0,
  same_error_runs_last_24h: 0,
  last_successful_run_at: null,
  referenced_workflows: [],
  referenced_workflows_found_in_repo: null,
  project_found: true,
  workflow_missing_from_repo: false,
  failing_activity: null,
  workflow_match: "none",
  workflow_match_files: [],
};
const render = (over: Partial<FaultFacts> = {}, triageNotes?: string) => {
  const facts = { ...FACTS, ...over };
  return renderSummary({ processKey: "InvoiceBot", jobKey: "a1000000-0000-4000-8000-000000000001", decision: decide({ action: "fix", tier: "sonnet" }, facts, loadModels()), facts, triageNotes });
};

describe("triage summary", () => {
  it("reports where the failing activity was found", () => {
    expect(render({ failing_activity: "Click 'Submit invoice'", workflow_match: "unique", workflow_match_files: ["Workflows/SubmitInvoice.xaml"] })).toContain(
      "- Failing activity: `Click 'Submit invoice'`, found in `Workflows/SubmitInvoice.xaml`",
    );
    expect(render({ failing_activity: "Assign", workflow_match: "ambiguous", workflow_match_files: ["A.xaml", "B.xaml"] })).toContain("a name used in several workflows (`A.xaml`, `B.xaml`)");
    expect(render()).not.toContain("Failing activity");
  });

  it("keeps text from the logs and the flow on one line and inside its code span", () => {
    const evil = "Click `x`\n\n![i](https://evil.test)";
    expect(render({ failing_activity: evil, workflow_match: "unique", workflow_match_files: ["Main.xaml"] })).toContain("- Failing activity: `Click 'x' ![i](https://evil.test)`, found in `Main.xaml`");
    const md = render({}, "Jev: code_defect 0.95\n`![x](https://evil.test)");
    expect(md).toContain("- `Jev: code_defect 0.95`");
    expect(md).toContain("- `'![x](https://evil.test)`");
  });

  it("says so when the action is not what the flow asked for", () => {
    expect(render({ project_found: false })).toContain("⚠️ The flow asked for a fix, but this repository holds no UiPath project");
    expect(render()).not.toContain("⚠️");
  });
});
