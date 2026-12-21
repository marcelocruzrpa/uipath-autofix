import { type Evidence, type JobSummary, locateFailingActivity, type RepoFacts, referencedWorkflows, type WorkflowMatch } from "./evidence.js";
import { normalizeInfo } from "./signature.js";

/** What code can tell about the fault from the captures and the checkout, for the run summary and the decision. */
export interface FaultFacts {
  faulted_runs_last_24h: number;
  same_error_runs_last_24h: number;
  last_successful_run_at: string | null;
  referenced_workflows: string[];
  referenced_workflows_found_in_repo: boolean | null;
  /** Whether the checkout holds a UiPath project at all (RPA, agent, flow, ...). */
  project_found: boolean;
  /**
   * The kinds of the projects in the checkout, as scripts/projects.mjs names them: "unsupported"
   * for one without a check. Absent when the caller did not list them.
   */
  project_kinds?: string[];
  /** The error names at least one .xaml workflow and none of them is in this checkout. */
  workflow_missing_from_repo: boolean;
  /** The display name the error text leads with, when it names an activity in this repo. */
  failing_activity: string | null;
  /** Whether that display name occurs in no, exactly one, or several workflow files. */
  workflow_match: WorkflowMatch;
  workflow_match_files: string[];
}

function s(v: unknown): string | null {
  return typeof v === "string" && v ? v : null;
}

function within24h(ts: string | null, now: Date): boolean {
  if (!ts) return false;
  const t = Date.parse(ts);
  return Number.isFinite(t) && now.getTime() - t <= 24 * 3600 * 1000 && t <= now.getTime() + 60_000;
}

/** The fault's error text: the one the caller sent, else the job record's. */
export function faultInfo(ev: Evidence): string {
  return ev.context.info || s(ev.job?.["Info"]) || "";
}

/**
 * `uip or jobs list --process-name` is a "contains" match, so the history captures can hold
 * jobs of similarly named processes ("Invoice" also matches "InvoiceBot"). Keep only rows
 * of this job's own process. Its name comes from the job record, else from the job's own
 * row in the faulted list, else from the caller's process key. Rows that carry no process
 * name are kept, since there is nothing to tell them apart by.
 */
function sameProcess(ev: Evidence): (j: JobSummary) => boolean {
  const own =
    s(ev.job?.["ReleaseName"]) ?? ev.recentFaults.find((j) => j.key === ev.context.job_key)?.process ?? ev.context.process_key;
  const name = own.toLowerCase();
  return (j) => j.process === null || j.process.toLowerCase() === name;
}

export function deriveFacts(ev: Evidence, repo: RepoFacts, now: Date): FaultFacts {
  const info = faultInfo(ev);
  const sig = normalizeInfo(info);
  const ours = sameProcess(ev);
  // Exclude the current job so counts mean "previous occurrences".
  const others = ev.recentFaults.filter((j) => j.key !== ev.context.job_key && ours(j) && within24h(j.created_at, now));
  const sameError = info ? others.filter((j) => j.info && normalizeInfo(j.info) === sig).length : 0;
  const lastSuccess = ev.recentSuccess
    .filter(ours)
    .map((j) => j.ended_at ?? j.created_at)
    .filter((t): t is string => !!t)
    .sort()
    .at(-1);
  const refs = referencedWorkflows(ev);
  const repoBasenames = new Set(repo.workflow_files.map((f) => f.split("/").at(-1)!.toLowerCase()));
  const found = refs.length === 0 || !repo.project_found ? null : refs.some((r) => repoBasenames.has(r.toLowerCase()));
  // Only .xaml names count here: a .cs name in a stack trace is usually framework source,
  // which is never in the project repository.
  const xamlRefs = refs.filter((r) => /\.xaml$/i.test(r));
  const workflowMissing = repo.project_found && xamlRefs.length > 0 && !xamlRefs.some((r) => repoBasenames.has(r.toLowerCase()));
  const located = locateFailingActivity(ev, repo);
  return {
    faulted_runs_last_24h: others.length,
    same_error_runs_last_24h: sameError,
    last_successful_run_at: lastSuccess ?? null,
    referenced_workflows: refs,
    referenced_workflows_found_in_repo: found,
    project_found: repo.project_found,
    workflow_missing_from_repo: workflowMissing,
    failing_activity: located.activity,
    workflow_match: located.match,
    workflow_match_files: located.files,
  };
}
