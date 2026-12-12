import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { evidenceFromRaw, locateFailingActivity, referencedWorkflows, scanRepo, toLogEntry, unwrap } from "../src/evidence.js";
import { deriveFacts } from "../src/facts.js";

const NOW = new Date("2026-11-21T12:00:00Z");
const noRepo = { project_found: false, workflow_files: [] };

describe("evidence parsing", () => {
  it("unwraps the uip {Result, Data} envelope", () => {
    expect(unwrap({ Result: "Success", Code: "JobGet", Data: { Key: "k" } })).toEqual({ Key: "k" });
    expect(unwrap([1, 2])).toEqual([1, 2]);
  });

  it("extracts fileName from an Orchestrator RawMessage", () => {
    const e = toLogEntry({
      Level: "Error",
      TimeStamp: "2026-11-21T10:00:00Z",
      Message: "boom",
      RawMessage: JSON.stringify({ message: "boom", fileName: "PostToERP", processVersion: "1.0.3" }),
    });
    expect(e).toEqual({ level: "Error", at: "2026-11-21T10:00:00Z", message: "boom", file: "PostToERP" });
  });

  it("requires job_key and process_key in context", () => {
    expect(() => evidenceFromRaw({ context: { job_key: "k" } })).toThrow(/process_key/);
  });

  it("reads the row shape `uip or jobs logs` really returns, which has no file name", () => {
    expect(toLogEntry({ Level: "Error", TimeStamp: "2026-11-21T10:00:00.000Z", Message: "boom" })).toEqual({
      level: "Error",
      at: "2026-11-21T10:00:00.000Z",
      message: "boom",
      file: null,
    });
  });

  it("merges the Fatal capture into the error logs, since --level Error excludes it", () => {
    const ev = evidenceFromRaw({
      context: { job_key: "k", process_key: "P", info: "x" },
      errorLogs: [{ Level: "Error", TimeStamp: "2026-01-01T00:00:01Z", Message: "e" }],
      fatalLogs: [{ Level: "Fatal", TimeStamp: "2026-01-01T00:00:02Z", Message: "f" }],
    });
    expect(ev.errorLogs.map((l) => l.level)).toEqual(["Error", "Fatal"]);
  });

  it("keeps referenced workflow names to one line of harmless characters", () => {
    const ev = evidenceFromRaw({
      context: { job_key: "k", process_key: "P", info: "x" },
      errorLogs: [
        { Level: "Error", Message: "m", FileName: "Evil`\n\n![x](https://evil.test/a)<img src=x>" },
        { Level: "Error", Message: "m", FileName: "Workflows\\Validação (v2)" },
      ],
    });
    const names = referencedWorkflows(ev);
    expect(names).toContain("Validação (v2).xaml");
    for (const n of names) expect(n).toMatch(/^[\p{L}\p{N}_ .\-()[\]]+$/u);
  });
});

describe("failing activity lookup", () => {
  const fault = (info: string, errorMessages: string[] = []) =>
    evidenceFromRaw({ context: { job_key: "k", process_key: "P", info }, errorLogs: errorMessages.map((Message) => ({ Level: "Error", Message })) });
  const repo = {
    project_found: true,
    workflow_files: ["Main.xaml", "Workflows/SubmitInvoice.xaml", "Workflows/Login.xaml"],
    activities: {
      "Click 'Submit invoice'": ["Workflows/SubmitInvoice.xaml"],
      Assign: ["Main.xaml", "Workflows/Login.xaml", "Workflows/SubmitInvoice.xaml"],
    },
  };

  it("finds the one workflow that contains the activity the error names", () => {
    const loc = locateFailingActivity(fault("Click 'Submit invoice': Could not find the user-interface (UI) element for this action."), repo);
    expect(loc).toEqual({ activity: "Click 'Submit invoice'", match: "unique", files: ["Workflows/SubmitInvoice.xaml"] });
  });

  it("reports a default display name as ambiguous instead of picking a file", () => {
    const loc = locateFailingActivity(fault("Assign: Object reference not set to an instance of an object."), repo);
    expect(loc.match).toBe("ambiguous");
    expect(loc.files).toHaveLength(3);
  });

  it("prefers a unique match from the error logs over an ambiguous one from Info", () => {
    const loc = locateFailingActivity(fault("Assign: boom", ["Click 'Submit invoice': boom"]), repo);
    expect(loc.match).toBe("unique");
  });

  it("matches nothing for an exception class name, an executor error or a missing index", () => {
    expect(locateFailingActivity(fault("System.NullReferenceException: Object reference not set"), repo).match).toBe("none");
    expect(locateFailingActivity(fault("Job stopped with an unexpected exit code: 0xE0434352"), repo).match).toBe("none");
    expect(locateFailingActivity(fault("Click 'Submit invoice': boom"), noRepo)).toEqual({ activity: null, match: "none", files: [] });
    expect(locateFailingActivity(fault("__proto__: boom"), repo).match).toBe("none");
  });

  it("carries the result in the facts", () => {
    expect(deriveFacts(fault("Click 'Submit invoice': boom"), repo, NOW)).toMatchObject({ failing_activity: "Click 'Submit invoice'", workflow_match: "unique", workflow_match_files: ["Workflows/SubmitInvoice.xaml"] });
  });

  it("indexes display names from the checked-out XAML, unescaping XML entities", () => {
    const dir = mkdtempSync(join(tmpdir(), "triage-repo-"));
    mkdirSync(join(dir, "Workflows"));
    writeFileSync(join(dir, "project.json"), "{}");
    writeFileSync(join(dir, "Main.xaml"), `<Activity><Sequence DisplayName="Main Sequence"><Assign DisplayName="Assign" /></Sequence></Activity>`);
    writeFileSync(join(dir, "Workflows", "Submit.xaml"), `<Activity><ui:NClick DisplayName="Click &quot;Submit&quot; &amp; wait" /><Assign DisplayName="Assign" /></Activity>`);
    const facts = scanRepo(dir);
    expect(facts.project_found).toBe(true);
    expect(facts.workflow_files).toEqual(["Main.xaml", "Workflows/Submit.xaml"]);
    expect(facts.activities).toEqual({
      "Main Sequence": ["Main.xaml"],
      Assign: ["Main.xaml", "Workflows/Submit.xaml"],
      'Click "Submit" & wait': ["Workflows/Submit.xaml"],
    });
    expect(locateFailingActivity(fault('Click "Submit" & wait: Timeout reached.'), facts).match).toBe("unique");
  });
});

describe("facts", () => {
  it("takes an agent or a flow for a UiPath project, and an empty repo for none", () => {
    const found = (...files: string[]) => {
      const dir = mkdtempSync(join(tmpdir(), "triage-repo-"));
      for (const f of files) writeFileSync(join(dir, f), "{}");
      return scanRepo(dir).project_found;
    };
    expect([found("agent.json"), found("project.uiproj"), found("project.json"), found("README.md")]).toEqual([true, true, true, false]);
  });

  it("counts earlier occurrences of the same error in 24h, excluding the current job", () => {
    const row = (Key: string, Info: string, CreationTime: string) => ({ Key, State: "Faulted", Info, CreationTime, ProcessName: "P" });
    const ev = evidenceFromRaw({
      context: { job_key: "current", process_key: "P", info: "Timeout after 30000 ms" },
      recentFaults: [
        row("current", "Timeout after 30000 ms", "2026-11-21T11:00:00Z"),
        row("a", "Timeout after 45000 ms", "2026-11-21T10:00:00Z"),
        row("b", "Something else", "2026-11-21T09:00:00Z"),
        row("c", "Timeout after 1 ms", "2026-11-20T11:00:00Z"), // 25h earlier
      ],
    });
    expect(deriveFacts(ev, noRepo, NOW)).toMatchObject({ same_error_runs_last_24h: 1, faulted_runs_last_24h: 2 });
  });

  it("counts history for this exact process only, since the CLI's name filter is a contains match", () => {
    const info = "HTTP 503 Service Unavailable";
    const row = (Key: string, name: Record<string, string>, hour: string) => ({ Key, State: "Faulted", Info: info, CreationTime: `2026-11-21T${hour}:00:00Z`, ...name });
    const ev = evidenceFromRaw({
      context: { job_key: "current", process_key: "Invoice", info },
      recentFaults: [
        row("current", { ProcessName: "Invoice" }, "11"),
        row("a", { ProcessName: "Invoice" }, "10"),
        row("b", { ProcessName: "InvoiceBot" }, "09"),
        row("c", { ReleaseName: "InvoiceBot_Test" }, "08"), // --all-fields rows use ReleaseName
        row("d", { ReleaseName: "invoice" }, "07"),
      ],
      recentSuccess: [
        { Key: "s1", State: "Successful", ProcessName: "InvoiceBot", EndTime: "2026-11-21T11:30:00Z" },
        { Key: "s2", State: "Successful", ProcessName: "Invoice", EndTime: "2026-11-21T06:00:00Z" },
      ],
    });
    const facts = deriveFacts(ev, noRepo, NOW);
    expect(facts.faulted_runs_last_24h).toBe(2); // a and d
    expect(facts.same_error_runs_last_24h).toBe(2);
    expect(facts.last_successful_run_at).toBe("2026-11-21T06:00:00Z");
  });

  it("takes the process name from the job record when it differs from the flow's process key", () => {
    const ev = evidenceFromRaw({
      context: { job_key: "current", process_key: "InvoiceBot", info: "boom" },
      job: { Key: "current", State: "Faulted", ReleaseName: "InvoiceBot_Production" },
      recentFaults: [
        { Key: "a", State: "Faulted", Info: "boom", ProcessName: "InvoiceBot_Production", CreationTime: "2026-11-21T10:00:00Z" },
        { Key: "b", State: "Faulted", Info: "boom", ProcessName: "InvoiceBot_Test", CreationTime: "2026-11-21T09:00:00Z" },
      ],
    });
    const facts = deriveFacts(ev, noRepo, NOW);
    expect(facts.same_error_runs_last_24h).toBe(1);
  });

  it("extracts clean workflow names from stack text", () => {
    const ev = evidenceFromRaw({
      context: { job_key: "k", process_key: "P", info: "boom\r\n   at Workflows\\SubmitInvoice.xaml\r\n   at Main.xaml: Assign; data.csv" },
    });
    const facts = deriveFacts(ev, noRepo, NOW);
    expect(facts.referenced_workflows.sort()).toEqual(["Main.xaml", "SubmitInvoice.xaml"]);
  });

  it("resolves referenced workflows against the repo", () => {
    const ev = evidenceFromRaw({ context: { job_key: "k", process_key: "P", info: "boom\r\n   at Workflows\\SubmitInvoice.xaml" } });
    const at = (...workflow_files: string[]) => deriveFacts(ev, { project_found: true, workflow_files }, NOW);
    expect(at("Workflows/SubmitInvoice.xaml")).toMatchObject({ referenced_workflows_found_in_repo: true, workflow_missing_from_repo: false, project_found: true });
    expect(at("Other.xaml")).toMatchObject({ referenced_workflows_found_in_repo: false, workflow_missing_from_repo: true });
    expect(deriveFacts(ev, noRepo, NOW)).toMatchObject({ project_found: false, workflow_missing_from_repo: false });
  });

  it("does not call a workflow missing because of a framework source file in a stack trace", () => {
    const ev = evidenceFromRaw({
      context: { job_key: "k", process_key: "P", info: "Assign: boom\r\n   at UiPath.Core.Activities.Assign.Execute() in D:\\a\\1\\s\\Activities\\Assign.cs:line 42" },
    });
    const facts = deriveFacts(ev, { project_found: true, workflow_files: ["Main.xaml"] }, NOW);
    expect(facts.referenced_workflows).toEqual(["Assign.cs"]);
    expect(facts.workflow_missing_from_repo).toBe(false);
  });

});
