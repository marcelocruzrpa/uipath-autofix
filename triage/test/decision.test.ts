import { describe, expect, it } from "vitest";
import { decide, loadModels, parseAction, tierOf } from "../src/decision.js";

const models = loadModels();
const here = { project_found: true, workflow_missing_from_repo: false };

describe("decision", () => {
  it("keeps our model ids and caps, whatever id the flow names", () => {
    expect(tierOf("claude-opus-5-5")).toBe("opus");
    expect(tierOf("sonnet")).toBe("sonnet");
    expect(decide({ action: "fix", tier: tierOf("claude-opus-9-9") }, here, models)).toMatchObject({ action: "fix", model: models.opus.id, effort: models.opus.effort, max_turns: models.opus.maxTurns, budget_usd: models.opus.budgetUsd, changed_because: null });
  });

  it("names an effort for each model that Claude Code knows, so that its default does not decide", () => {
    for (const m of Object.values(models)) expect(["low", "medium", "high", "xhigh", "max"], m.id).toContain(m.effort);
  });

  it("refuses another model family or action", () => {
    for (const m of ["gpt-9", "claude-haiku-5-5", "opus; rm -rf", "sonnet\nx=1", "", undefined]) expect(() => tierOf(m), String(m)).toThrow(/invalid model/);
    for (const a of ["skip", "fix\nx=1", "", undefined]) expect(() => parseAction(a), String(a)).toThrow(/invalid action/);
  });

  it("does not fix source that is not in this repository", () => {
    expect(decide({ action: "fix", tier: "sonnet" }, { ...here, project_found: false }, models)).toMatchObject({ action: "investigate", changed_because: expect.stringMatching(/no UiPath project/) });
    expect(decide({ action: "fix", tier: "sonnet" }, { ...here, workflow_missing_from_repo: true }, models)).toMatchObject({ action: "investigate", changed_because: expect.stringMatching(/not in this repository/) });
    expect(decide({ action: "investigate", tier: "sonnet" }, { ...here, project_found: false }, models).changed_because).toBeNull();
  });

  it("does not fix a repository whose projects are all of a type without a check", () => {
    const fix = (project_kinds?: string[]) => decide({ action: "fix", tier: "sonnet" }, { ...here, project_kinds }, models);
    expect(fix(["unsupported"])).toMatchObject({ action: "investigate", changed_because: expect.stringMatching(/no UiPath project of a type that this Action can check/) });
    expect(fix([])).toMatchObject({ action: "investigate" });
    expect(fix(["flow", "unsupported"])).toMatchObject({ action: "fix", changed_because: null });
    expect(fix(undefined)).toMatchObject({ action: "fix", changed_because: null });
  });
});
