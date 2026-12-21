import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { FaultFacts } from "./facts.js";

export type Action = "investigate" | "fix";
export type Tier = "sonnet" | "opus";
export type Models = Record<Tier, { id: string; effort: string; maxTurns: number; budgetUsd: number }>;

export interface Decision {
  action: Action;
  tier: Tier;
  model: string;
  effort: string;
  max_turns: number;
  budget_usd: number;
  /** One line for job outputs and comments. */
  reason: string;
  /** Why the action differs from the flow's, or null when it does not. */
  changed_because: string | null;
}

/** models.json lives at triage/ root; resolve it from src/ (tests) or dist/src/ (built). */
export function loadModels(): Models {
  const candidates = ["../models.json", "../../models.json"].map((p) => fileURLToPath(new URL(p, import.meta.url)));
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error(`models.json not found (tried: ${candidates.join(", ")})`);
  return JSON.parse(readFileSync(found, "utf8")) as Models;
}

export function parseAction(action: string | undefined): Action {
  if (action !== "fix" && action !== "investigate") throw new Error(`invalid action: ${JSON.stringify((action ?? "").slice(0, 60))} (expected fix or investigate)`);
  return action;
}

/** "opus", "sonnet" or a model id of either family → our tier. The id, effort, turns and budget stay ours. */
export function tierOf(model: string | undefined): Tier {
  const m = /^(?:claude-)?(opus|sonnet)(?:-[a-z0-9-]+)?$/.exec(model ?? "");
  if (!m) throw new Error(`invalid model: ${JSON.stringify((model ?? "").slice(0, 60))} (expected sonnet, opus or a model id of either)`);
  return m[1] as Tier;
}

/**
 * The FaultTriage flow decides what to do and with which model. What is left to check here is
 * the one thing the flow cannot see: whether the source to fix is in this repository.
 */
export function decide(
  wanted: { action: Action; tier: Tier },
  facts: Pick<FaultFacts, "project_found" | "workflow_missing_from_repo" | "project_kinds">,
  models: Models,
): Decision {
  let changed: string | null = null;
  if (wanted.action === "fix" && !facts.project_found) changed = "this repository holds no UiPath project, so there is nothing to fix here";
  else if (wanted.action === "fix" && facts.project_kinds && !facts.project_kinds.some((k) => k !== "unsupported"))
    changed = "this repository holds no UiPath project of a type that this Action can check, so no fix could be proposed";
  else if (wanted.action === "fix" && facts.workflow_missing_from_repo) changed = "the workflow the error names is not in this repository";
  const action = changed ? "investigate" : wanted.action;
  const m = models[wanted.tier];
  return {
    action,
    tier: wanted.tier,
    model: m.id,
    effort: m.effort,
    max_turns: m.maxTurns,
    budget_usd: m.budgetUsd,
    reason: `${action} · ${wanted.tier}${changed ? ` (the flow asked for a fix, but ${changed})` : ""}`,
    changed_because: changed,
  };
}
