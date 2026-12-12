// The project check decides whether a fix may become a pull request.
import assert from "node:assert/strict";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { tokenProblems } from "../agent-tokens.mjs";
import { projectsOf } from "../projects.mjs";
import { buildVerdict as verdict, validationVerdict } from "../studio-verdict.mjs";
import { bash, git, hasPython, noBash, posix, tempDir, tempFile, tempRepo, TOOLKIT, writeFiles } from "./helpers.mjs";

const analyzed = (over = {}, Findings = []) => ({ Result: "Success", Data: { Success: true, Summary: { Critical: 0, Error: 0, Warning: 2, ...over }, Findings } });
const packed = { Result: "Success", Data: { Success: true } };
const BC = { Level: "Error", ErrorCode: "ERROR", Description: "BC30456: 'ParseExactly' is not a member of 'Date'.", FilePath: "C:\\a\\p\\ReadInvoice.xaml" };

describe("build verdict", () => {
  it("passes a clean project with warnings", () => assert.deepEqual(verdict("P", 0, analyzed(), 0, packed), { ok: true, text: "P: analyze found no errors (2 warnings), and the project packs." }));
  it("fails on an error finding although analyze exits 0 and reports success", () => {
    const v = verdict("P", 0, analyzed({ Error: 1 }, [BC]), 0, packed);
    assert.equal(v.ok, false);
    assert.match(v.text, /- ReadInvoice\.xaml: BC30456/);
  });
  it("fails on an error count without a finding, a failed pack, and unreadable output", () => {
    assert.equal(verdict("P", 0, analyzed({ Error: 1 }), 0, packed).ok, false);
    assert.match(verdict("P", 0, analyzed(), 1, { Result: "Failure", Message: "Pack failed: x" }).text, /Pack failed: x/);
    assert.equal(verdict("P", 0, null, 0, packed).ok, false);
    assert.equal(verdict("P", 0, analyzed(), 0, null).ok, false);
  });
});

describe("validation verdict", () => {
  const failed = (...errors) => ({ result: { Result: "Failure", Data: { Errors: errors } }, tokens: [] });
  const ok = { result: { Result: "Success" }, tokens: [] };
  const flowFailed = { result: { Result: "Failure", Message: "Validation failed for x", Instructions: "Found 1 error(s):\n  - [error] [edges[edge_1]] stale handle\n  - [warning] [x] careful" }, tokens: [] };

  it("passes when the fix adds no error, and lists the ones that were there", () => {
    assert.equal(validationVerdict("agent", "A", ok, ok).ok, true);
    const v = validationVerdict("flow", "F", flowFailed, flowFailed);
    assert.equal(v.ok, true);
    assert.match(v.text, /no new errors.*\nThese errors were there before the fix:\n- \[edges\[edge_1\]\] stale handle$/s);
    assert.doesNotMatch(v.text, /careful/, "warnings are not errors");
  });
  it("fails on an added error, also when the same error existed once before", () => {
    const v = validationVerdict("agent", "A", failed("old"), failed("old", "new"));
    assert.deepEqual([v.ok, v.text], [false, "A (agent): the fix adds validation errors.\n- new"]);
    assert.equal(validationVerdict("agent", "A", failed("old"), failed("old", "old")).ok, false);
  });
  it("fails on prompts that are out of step, and on an unreadable result", () => {
    assert.equal(validationVerdict("agent", "A", ok, { ...ok, tokens: ["messages[0]: contentTokens does not match content"] }).ok, false);
    assert.equal(validationVerdict("agent", "A", ok, { result: null, tokens: [] }).ok, false);
    assert.equal(validationVerdict("agent", "A", { result: null }, ok).ok, true, "an unreadable original proves nothing against the fix");
  });
});

describe("agent prompts", () => {
  const message = (content, ...contentTokens) => ({ messages: [{ role: "user", content, contentTokens }] });
  it("accepts tokens that spell the content", () => {
    const tokens = [{ type: "simpleText", rawString: "Ask " }, { type: "variable", rawString: "input.q" }, { type: "simpleText", rawString: " with " }, { type: "expression", rawString: "tools.Search" }];
    assert.deepEqual(tokenProblems(message("Ask {{input.q}} with @{tools.Search}", ...tokens)), []);
    assert.deepEqual(tokenProblems(message("Ask {{ input.q }} with @{tools.Search}", ...tokens)), []);
  });
  it("reports a change to only one copy", () => {
    assert.equal(tokenProblems(message("New", { type: "simpleText", rawString: "Old" })).length, 1);
    assert.equal(tokenProblems({ messages: [{ role: "system", content: "x" }] }).length, 1);
  });
});

describe("projects", () => {
  const repo = (files) => ({ has: (p) => Object.hasOwn(files, p.replace(/\\/g, "/")), read: (p) => files[p.replace(/\\/g, "/")] });
  const type = (ProjectType) => JSON.stringify({ ProjectType });
  const fs = repo({
    "Bot/project.json": "{}",
    "Bot/project.uiproj": type("Process"),
    "Help/project.uiproj": type("Agent"),
    "Help/agent.json": "{}",
    "Flow/project.uiproj": type("Flow"),
    "Flow/1234/agent.json": "{}",
    "Coded/project.uiproj": type("Agent"),
    "App/project.uiproj": type("AppV2"),
    "Broken/project.uiproj": "{",
  });
  const of = (...files) => projectsOf(files, fs).map((p) => `${p.kind} ${p.root}`);

  it("finds the nearest project and its kind", () => {
    assert.deepEqual(of("Bot/Sub/a.xaml", "Bot/b.xaml", "Help/resources/T/resource.json", "Flow/x.flow", "README.md"), ["rpa Bot", "flow Flow", "agent Help"]);
  });
  it("checks the flow around an inline agent too", () => assert.deepEqual(of("Flow/1234/agent.json"), ["flow Flow", "inline-agent Flow/1234"]));
  it("calls what it cannot check unsupported", () => assert.deepEqual(of("Coded/main.py", "App/app.json", "Broken/x.json"), ["unsupported App", "unsupported Broken", "unsupported Coded"]));
  it("takes the repository root", () => assert.deepEqual(projectsOf(["Main.xaml"], repo({ "project.json": "{}" })), [{ kind: "rpa", root: "." }]));
});

const XAML = (label) => `<Activity x:Class="Main" xmlns="http://schemas.microsoft.com/netfx/2009/xaml/activities" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"><Sequence DisplayName="${label}" /></Activity>\n`;

/** Run the check on a one-file change, with a `uip` that packs only when FAKE_PACK_OK is 1. */
function check(path, { packOk = true, project = true, env = {} } = {}) {
  const files = { [path]: XAML("old"), ...(project ? { "P/project.json": "{}\n" } : {}) };
  const repo = tempRepo(files);
  writeFiles(repo, { [path]: XAML("new") });
  const patch = tempFile("fix.patch", git(repo, ["diff", "--binary"]));
  git(repo, ["checkout", "-q", "--", "."]);
  const bin = tempDir();
  writeFileSync(join(bin, "uip"), `#!/usr/bin/env bash
echo "$2 $3 $(grep -c 'DisplayName="new"' "$3"/*.xaml)" >> "$FAKE_LOG"
if [[ "$2" == analyze ]]; then echo '${JSON.stringify(analyzed())}'; exit 0; fi
if [[ "$FAKE_PACK_OK" == 1 ]]; then echo '${JSON.stringify(packed)}'; exit 0; fi
echo '{"Result":"Failure","Message":"Pack failed: [Main.xaml] BC1"}'; exit 1
`);
  chmodSync(join(bin, "uip"), 0o755);
  const report = join(tempDir(), "studio.txt");
  const log = tempFile("uip.log", "");
  const r = bash("studio-check.sh", [patch, report], { cwd: repo, path: bin, env: { TOOLKIT_DIR: TOOLKIT, FAKE_LOG: posix(log), FAKE_PACK_OK: packOk ? "1" : "0", GITHUB_OUTPUT: "", GITHUB_STEP_SUMMARY: "", PROTECTED_PATHS: "", RPA_ON_ANY_OS: "1", ...env } });
  return { code: r.code, out: r.out, report: readFileSync(report, "utf8"), uip: readFileSync(log, "utf8") };
}

describe("studio-check.sh", { skip: noBash || (hasPython ? false : "python is not available for the XML check") }, () => {
  it("builds the fixed files, not the original ones", () => {
    const r = check("P/Main.xaml");
    assert.match(r.out, /result=passed/, r.out);
    assert.deepEqual(r.uip.trim().split("\n"), ["analyze P 1", "pack P 1"]);
  });
  it("fails when the project does not pack", () => {
    const r = check("P/Main.xaml", { packOk: false });
    assert.match(r.out, /result=failed/);
    assert.match(r.report, /BC1/);
  });
  it("skips a change outside any project.json", () => {
    const r = check("flow/Main.xaml", { project: false });
    assert.match(r.out, /result=skipped/, r.out);
    assert.equal(r.uip, "");
  });
  it("refuses a protected path before it builds anything", () => {
    const r = check("P/Main.xaml", { env: { PROTECTED_PATHS: "P" } });
    assert.match(r.out, /result=failed/);
    assert.match(r.report, /protected by this project/);
    assert.equal(r.uip, "");
  });
  it("never passes an RPA project on a runner that cannot build it", { skip: process.platform === "win32" && "this is Windows" }, () => {
    const r = check("P/Main.xaml", { env: { RPA_ON_ANY_OS: "" } });
    assert.match(r.out, /result=failed/);
    assert.match(r.report, /can only be built on Windows/);
  });
});

describe("studio-check.sh on an agent", { skip: noBash }, () => {
  const agent = (version, content, token = content) => `${JSON.stringify({ version, messages: [{ role: "system", content, contentTokens: [{ type: "simpleText", rawString: token }] }] }, null, 2)}\n`;
  // A `uip` that refuses an agent of version 1 until it is refreshed, which rewrites the tokens.
  const UIP = `#!/usr/bin/env bash
f="$3/agent.json"
if [[ "$2" == refresh ]]; then sed -i 's/"version": "1"/"version": "2"/' "$f"; echo '{"Result":"Success"}'; exit 0; fi
if grep -q '"version": "1"' "$f"; then echo '{"Result":"Failure","Code":"AgentValidationOutdated","Message":"outdated"}'; exit 1; fi
if grep -q BROKEN "$f"; then echo '{"Result":"Failure","Data":{"Errors":["broken"]}}'; exit 1; fi
echo '{"Result":"Success"}'
`;
  function run(before, after) {
    const repo = tempRepo({ "Help/project.uiproj": '{"ProjectType":"Agent"}\n', "Help/agent.json": before });
    writeFiles(repo, { "Help/agent.json": after });
    const patch = tempFile("fix.patch", git(repo, ["diff", "--binary"]));
    git(repo, ["checkout", "-q", "--", "."]);
    const bin = tempDir();
    writeFileSync(join(bin, "uip"), UIP);
    chmodSync(join(bin, "uip"), 0o755);
    return bash("studio-check.sh", [patch, join(tempDir(), "r.txt")], { cwd: repo, path: bin, env: { TOOLKIT_DIR: TOOLKIT, GITHUB_OUTPUT: "", GITHUB_STEP_SUMMARY: "", PROTECTED_PATHS: "" } }).out;
  }
  it("passes a good prompt change", () => assert.match(run(agent("2", "a"), agent("2", "b")), /result=passed/));
  it("fails a change that breaks the agent", () => assert.match(run(agent("2", "a"), agent("2", "BROKEN")), /- broken\nresult=failed/));
  it("passes when it was already broken the same way", () => assert.match(run(agent("2", "BROKEN a"), agent("2", "BROKEN b")), /result=passed/));
  it("sees a half-changed prompt in an outdated agent, which the refresh would hide", () => {
    assert.match(run(agent("1", "a"), agent("1", "b")), /result=passed/);
    assert.match(run(agent("1", "a"), agent("1", "b", "a")), /contentTokens does not match content\nresult=failed/);
  });
});
