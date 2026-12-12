// The Studio check decides whether a fix may become a pull request.
import assert from "node:assert/strict";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { projectRoot } from "../project-roots.mjs";
import { verdict } from "../studio-verdict.mjs";
import { bash, git, hasPython, noBash, posix, tempDir, tempFile, tempRepo, TOOLKIT, writeFiles } from "./helpers.mjs";

const analyzed = (over = {}, Findings = []) => ({ Result: "Success", Data: { Success: true, Summary: { Critical: 0, Error: 0, Warning: 2, ...over }, Findings } });
const packed = { Result: "Success", Data: { Success: true } };
const BC = { Level: "Error", ErrorCode: "ERROR", Description: "BC30456: 'ParseExactly' is not a member of 'Date'.", FilePath: "C:\\a\\p\\ReadInvoice.xaml" };

describe("studio verdict", () => {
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

it("finds the project nearest to a changed file", () => {
  const has = (...dirs) => (d) => dirs.includes(d);
  assert.equal(projectRoot("InvoiceEntry/Sub/a.xaml", has("InvoiceEntry")), "InvoiceEntry");
  assert.equal(projectRoot("Main.xaml", has(".")), ".");
  assert.equal(projectRoot("A/B/x.cs", has(".", "A/B")), "A/B");
  assert.equal(projectRoot("flow/x.flow", has("other")), null);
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
  const r = bash("studio-check.sh", [patch, report], { cwd: repo, path: bin, env: { TOOLKIT_DIR: TOOLKIT, FAKE_LOG: posix(log), FAKE_PACK_OK: packOk ? "1" : "0", GITHUB_OUTPUT: "", GITHUB_STEP_SUMMARY: "", PROTECTED_PATHS: "", ...env } });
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
});
