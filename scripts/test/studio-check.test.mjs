// The project check decides whether a fix may become a pull request.
import assert from "node:assert/strict";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { extraChecks, scriptProblems, tokenProblems, xmlScriptProblems } from "../extra-checks.mjs";
import { projectsOf } from "../projects.mjs";
import { toResult } from "../python-check.mjs";
import { buildVerdict as verdict, validationVerdict } from "../studio-verdict.mjs";
import { bash, git, hasPython, noBash, posix, tempDir, tempFile, tempRepo, TOOLKIT, writeFiles } from "./helpers.mjs";

const analyzed = (over = {}, Findings = []) => ({ Result: "Success", Data: { Success: true, Summary: { Critical: 0, Error: 0, Warning: 2, ...over }, Findings } });
const packed = { Result: "Success", Data: { Success: true } };
const RULE = { Level: "Error", ErrorCode: "ST-NMG-001", Description: "Variable name is not valid.", FilePath: "C:\\a\\p\\Main.xaml" };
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
  it("passes when the errors were there before the fix, and lists them", () => {
    const v = verdict("P", 0, analyzed({ Error: 1 }, [RULE]), 0, packed, analyzed({ Error: 1 }, [{ ...RULE, FilePath: "D:\\tmp\\base\\p\\Main.xaml" }]));
    assert.deepEqual([v.ok, v.text], [true, "P: analyze found no new errors (2 warnings), and the project packs.\nThese errors were there before the fix:\n- Main.xaml: Variable name is not valid. (ST-NMG-001)"]);
  });
  it("fails on an error that the fix adds, also when the same error existed once before", () => {
    const v = verdict("P", 0, analyzed({ Error: 2 }, [RULE, BC]), 0, packed, analyzed({ Error: 1 }, [RULE]));
    assert.deepEqual([v.ok, v.text], [false, "P: the build failed.\n- ReadInvoice.xaml: BC30456: 'ParseExactly' is not a member of 'Date'."]);
    assert.equal(verdict("P", 0, analyzed({ Error: 2 }, [RULE, RULE]), 0, packed, analyzed({ Error: 1 }, [RULE])).ok, false);
  });
  it("takes an unreadable original for one without errors, and still fails when the pack fails", () => {
    assert.equal(verdict("P", 0, analyzed({ Error: 1 }, [RULE]), 0, packed, null).ok, false);
    assert.equal(verdict("P", 0, analyzed({ Error: 1 }, [RULE]), 1, null, analyzed({ Error: 1 }, [RULE])).ok, false);
  });
});

describe("validation verdict", () => {
  const failed = (...errors) => ({ result: { Result: "Failure", Data: { Errors: errors } }, extra: [] });
  const ok = { result: { Result: "Success" }, extra: [] };
  const flowFailed = { result: { Result: "Failure", Message: "Validation failed for x", Instructions: "Found 1 error(s):\n  - [error] [edges[edge_1]] stale handle\n  - [warning] [x] careful" }, extra: [] };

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
    assert.equal(validationVerdict("agent", "A", ok, { ...ok, extra: ["messages[0]: contentTokens does not match content"] }).ok, false);
    assert.equal(validationVerdict("agent", "A", ok, { result: null, extra: [] }).ok, false);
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

it("turns ruff's findings into comparable texts, without line numbers", () => {
  assert.deepEqual(toResult([], "P"), { Result: "Success" });
  assert.deepEqual(toResult([{ filename: join(process.cwd(), "P", "src", "a.py"), code: "F821", message: "Undefined name `y`", location: { row: 4 } }], "P"), { Result: "Failure", Data: { Errors: ["src/a.py: Undefined name `y` (F821)"] } });
});

it("fails a Python fix when ruff cannot run, instead of taking it for clean", { skip: noBash }, () => {
  const run = (ruff) => {
    const repo = tempRepo({ "F/pyproject.toml": "\n", "F/uipath.json": "{}\n", "F/main.py": "x = 1\n" });
    writeFiles(repo, { "F/main.py": "x = 2\n" });
    const patch = tempFile("fix.patch", git(repo, ["diff", "--binary"]));
    git(repo, ["checkout", "-q", "--", "."]);
    const env = { TOOLKIT_DIR: TOOLKIT, GITHUB_OUTPUT: "", GITHUB_STEP_SUMMARY: "", PROTECTED_PATHS: "" };
    return bash("studio-check.sh", [patch, join(tempDir(), "r.txt")], { cwd: repo, path: ruff, env }).out;
  };
  const bin = tempDir();
  writeFileSync(join(bin, "ruff"), "#!/usr/bin/env bash\nexit 2\n");
  chmodSync(join(bin, "ruff"), 0o755);
  assert.match(run(bin), /no readable result\.\nresult=failed/);
});

describe("script syntax", () => {
  const script = (code) => ({ do: [{ Add: { run: { script: { language: "javascript", code } } } }] });
  it("parses scripts and expressions without running them", () => {
    globalThis.ran = false;
    assert.deepEqual(scriptProblems(script("globalThis.ran = true; const x = await f(); return { x };")), []);
    assert.equal(globalThis.ran, false);
    assert.deepEqual(scriptProblems({ set: "${ { ...($input || {}) } }", as: "${$input}", c: "=js:$vars.a?.b > 1", text: "costs $5 {really}", as2: "{ ...$context }" }), []);
  });
  it("says where the error is", () => {
    assert.match(scriptProblems(script("return {;"))[0], /^\/do\/0\/Add\/run\/script\/code: script has a JavaScript syntax error/);
    assert.match(scriptProblems({ a: { if: "${ 1 + }" } })[0], /^\/a\/if: expression/);
  });
  it("adds nothing for a kind that is checked as a folder, and reports a file it cannot read", () => {
    const dir = tempDir();
    for (const kind of ["flow", "python"]) assert.deepEqual(extraChecks(kind, dir), []);
    for (const kind of ["agent", "api", "bpmn", "case"]) assert.equal(extraChecks(kind, dir).length, 1, kind);
    assert.deepEqual(extraChecks("flow", join(dir, "missing")), ["the project folder cannot be read"]);
  });
  it("parses the expressions of each flow in the folder, but not the copied node types or a script", () => {
    const flow = (url) => ({
      nodes: [{ id: "call", type: "core.action.http.v2", inputs: { url, script: "not parsed here {" }, model: { expansion: { edges: [{ data: { conditionExpression: "=js:vars.call.error" } }] } } }],
      subflows: { s: { nodes: [{ id: "inner", inputs: { when: "=js:$vars.a ||" } }] } },
      definitions: [{ nodeType: "core.action.http.v2", model: { expansion: { edges: [{ data: { conditionExpression: "=js:vars.{nodeId}.error" } }] } } }],
      variables: { text: "${ not an API workflow" },
    });
    const dir = tempDir();
    writeFiles(dir, { "A.flow": JSON.stringify(flow("=js:`/repos/${$vars.repo}` +")), "notes.txt": "=js:(" });
    assert.deepEqual(
      extraChecks("flow", dir).map((p) => p.replace(/ error: .*/, " error")),
      ["A.flow: /nodes[call]/inputs/url: expression has a JavaScript syntax error", "A.flow: /subflows/s/nodes[inner]/inputs/when: expression has a JavaScript syntax error"],
    );
    writeFiles(dir, { "A.flow": JSON.stringify(flow("=js:`/repos/${$vars.repo}`")), "B.flow": "{" });
    assert.deepEqual(extraChecks("flow", dir).map((p) => p.replace(/ error: .*/, " error")), ["A.flow: /subflows/s/nodes[inner]/inputs/when: expression has a JavaScript syntax error", "B.flow cannot be read"]);
  });
  it("names a node by its id, so that an error that was there before keeps its text when a node is added", () => {
    const nodes = (...ids) => ({ nodes: ids.map((id) => ({ id, inputs: { c: id === "old" ? "=js:(" : "=js:1" } })) });
    assert.deepEqual(scriptProblems(nodes("old"), "", true), scriptProblems(nodes("new", "old"), "", true));
  });
  it("reads BPMN attributes and text, with their escapes", () => {
    assert.deepEqual(xmlScriptProblems('<a b="=js:$vars.x &gt; 1 &amp;&amp; $vars.y === &quot;z&quot;">=js:$vars.t</a>'), []);
    assert.equal(xmlScriptProblems('<a b="=js:$vars.x &gt;"><c>=js:(1</c></a>').length, 2);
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
    "B/project.uiproj": type("ProcessOrchestration"),
    "C/project.uiproj": type("CaseManagement"),
    "W/project.uiproj": type("Api"),
    "Py/project.uiproj": type("Agent"),
    "Py/pyproject.toml": "",
    "Py/uipath.json": "{}",
    "Fn/pyproject.toml": "",
    "Fn/uipath.json": "{}",
    "Js/package.json": "{}",
    "Js/uipath.json": "{}",
    "Broken/project.uiproj": "{",
  });
  const of = (...files) => projectsOf(files, fs).map((p) => `${p.kind} ${p.root}`);

  it("finds the nearest project and its kind", () => {
    assert.deepEqual(of("Bot/Sub/a.xaml", "Bot/b.xaml", "Help/resources/T/resource.json", "Flow/x.flow", "README.md"), ["rpa Bot", "flow Flow", "agent Help"]);
  });
  it("knows the other Maestro kinds and API workflows", () => assert.deepEqual(of("B/x.bpmn", "C/caseplan.json", "W/Workflow.json"), ["bpmn B", "case C", "api W"]));
  it("knows Python agents and functions, but not JavaScript ones", () => assert.deepEqual(of("Py/main.py", "Fn/src/a.py", "Js/functions/a.ts"), ["python Fn", "python Py"]));
  it("checks the flow around an inline agent too", () => assert.deepEqual(of("Flow/1234/agent.json"), ["flow Flow", "inline-agent Flow/1234"]));
  it("calls what it cannot check unsupported", () => assert.deepEqual(of("Coded/main.py", "App/app.json", "Broken/x.json"), ["unsupported App", "unsupported Broken", "unsupported Coded"]));
  it("takes the repository root", () => assert.deepEqual(projectsOf(["Main.xaml"], repo({ "project.json": "{}" })), [{ kind: "rpa", root: "." }]));
});

const XAML = (label) => `<Activity x:Class="Main" xmlns="http://schemas.microsoft.com/netfx/2009/xaml/activities" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"><Sequence DisplayName="${label}" /></Activity>\n`;

/**
 * Run the check on a one-file change, with a `uip` that packs only when FAKE_PACK_OK is 1. Its
 * analyze reports `errors` for the fixed project and `errorsBefore` for the original.
 */
function check(path, { packOk = true, project = true, env = {}, errors = [], errorsBefore = [] } = {}) {
  const files = { [path]: XAML("old"), ...(project ? { "P/project.json": "{}\n" } : {}) };
  const repo = tempRepo(files);
  writeFiles(repo, { [path]: XAML("new") });
  const patch = tempFile("fix.patch", git(repo, ["diff", "--binary"]));
  git(repo, ["checkout", "-q", "--", "."]);
  const bin = tempDir();
  writeFileSync(join(bin, "uip"), `#!/usr/bin/env bash
skip=""; [[ " $* " == *" --skip-analyze "* ]] && skip=" --skip-analyze"
echo "$2 $3 $(grep -c 'DisplayName="new"' "$3"/*.xaml)$skip" | sed 's# [^ ]*/base/# base/#' >> "$FAKE_LOG"
if [[ "$2" == analyze && "$3" == */base/* ]]; then echo '${JSON.stringify(analyzed({ Error: errorsBefore.length }, errorsBefore))}'; exit 0; fi
if [[ "$2" == analyze ]]; then echo '${JSON.stringify(analyzed({ Error: errors.length }, errors))}'; exit 0; fi
# Like uip, a pack that analyzes fails on the analyzer's errors, also those that were there before.
if [[ -z "$skip" && ${errors.length} -gt 0 ]]; then echo '{"Result":"Failure","Message":"Pack failed: the analyzer found errors"}'; exit 1; fi
[[ -d "$4" ]] || { echo '{"Result":"Failure","Message":"Pack failed: no output folder"}'; exit 1; }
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
    assert.deepEqual(r.uip.trim().split("\n"), ["analyze P 1", "pack P 1 --skip-analyze"]);
  });
  it("fails when the project does not pack", () => {
    const r = check("P/Main.xaml", { packOk: false });
    assert.match(r.out, /result=failed/);
    assert.match(r.report, /BC1/);
  });
  it("analyzes the original only when the fixed project has errors, and passes the ones that were there", () => {
    const r = check("P/Main.xaml", { errors: [RULE], errorsBefore: [RULE] });
    assert.match(r.out, /result=passed/, r.out);
    assert.match(r.report, /no new errors.*\nThese errors were there before the fix:\n- Main\.xaml: Variable name is not valid/s);
    assert.deepEqual(r.uip.trim().split("\n"), ["analyze P 1", "analyze base/P 0", "pack P 1 --skip-analyze"]);
  });
  it("fails on an analyzer error that the fix adds", () => {
    const r = check("P/Main.xaml", { errors: [RULE] });
    assert.match(r.out, /result=failed/, r.out);
    assert.match(r.report, /the build failed\.\n- Main\.xaml: Variable name is not valid/);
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

it("calls a fix to a project without a check unsupported, so that no repair is tried, also next to one that passes", { skip: noBash }, () => {
  const repo = tempRepo({ "App/project.uiproj": '{"ProjectType":"AppV2"}\n', "App/app.json": "{}\n", "W/project.uiproj": '{"ProjectType":"Api"}\n', "W/Workflow.json": '{"a":1}\n' });
  writeFiles(repo, { "App/app.json": '{"a":2}\n', "W/Workflow.json": '{"a":2}\n' });
  const patch = tempFile("fix.patch", git(repo, ["diff", "--binary"]));
  git(repo, ["checkout", "-q", "--", "."]);
  const bin = tempDir();
  writeFileSync(join(bin, "uip"), `#!/usr/bin/env bash\necho '{"Result":"Success"}'\n`);
  chmodSync(join(bin, "uip"), 0o755);
  const r = bash("studio-check.sh", [patch, join(tempDir(), "r.txt")], { cwd: repo, path: bin, env: { TOOLKIT_DIR: TOOLKIT, GITHUB_OUTPUT: "", GITHUB_STEP_SUMMARY: "", PROTECTED_PATHS: "" } });
  assert.match(r.out, /App: there is no check for this type of project/);
  assert.match(r.out, /W\/Workflow\.json \(api\): validation found no errors/);
  assert.match(r.out, /result=unsupported\n$/);
});

it("validates every BPMN file of a project, and an API workflow under its own file name", { skip: noBash }, () => {
  const repo = tempRepo({ "B/project.uiproj": '{"ProjectType":"ProcessOrchestration"}\n', "B/a.bpmn": "<a/>\n", "B/b.bpmn": "<b/>\n", "W/project.uiproj": '{"ProjectType":"Api","MainFile":"Price.json"}\n', "W/Price.json": '{"a":1}\n' });
  writeFiles(repo, { "B/a.bpmn": "<a x='1'/>\n", "W/Price.json": '{"a":2}\n' });
  const patch = tempFile("fix.patch", git(repo, ["diff", "--binary"]));
  git(repo, ["checkout", "-q", "--", "."]);
  const bin = tempDir();
  const log = tempFile("uip.log", "");
  writeFileSync(join(bin, "uip"), `#!/usr/bin/env bash\necho "$*" | sed 's# [^ ]*/base/# base/#' >> "$FAKE_LOG"; echo '{"Result":"Success"}'\n`);
  chmodSync(join(bin, "uip"), 0o755);
  const r = bash("studio-check.sh", [patch, join(tempDir(), "r.txt")], { cwd: repo, path: bin, env: { TOOLKIT_DIR: TOOLKIT, FAKE_LOG: posix(log), GITHUB_OUTPUT: "", GITHUB_STEP_SUMMARY: "", PROTECTED_PATHS: "" } });
  assert.match(r.out, /result=passed/, r.out);
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n").map((l) => l.replace(" --output json", "")), [
    "maestro bpmn validate base/B/a.bpmn", "maestro bpmn validate B/a.bpmn", "maestro bpmn validate base/B/b.bpmn", "maestro bpmn validate B/b.bpmn",
    "api-workflow validate base/W/Price.json", "api-workflow validate W/Price.json",
  ]);
});
