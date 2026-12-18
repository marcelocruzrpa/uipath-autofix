// The evidence step decides what Claude and the uploaded artifacts get to see.
import assert from "node:assert/strict";
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { hasCredential, redact, text, titleLine } from "../lib/scrub.mjs";
import { correlate } from "../queue-evidence.mjs";
import { scrub } from "../scrub-evidence.mjs";
import { bash, fakeGh, noBash, posix, tempDir, tempFile, writeFiles } from "./helpers.mjs";

const JOB = "a1000000-0000-4000-8000-000000000001";

describe("redaction", () => {
  it("removes personal data from published text and keeps what explains the fault", () => {
    const s = `Record 7 of 7: jo.berg@example.com, card 4111 1111 1111 1111, +351 912 345 678, IBAN PT50000201231234567890154, job ${JOB}, timeout 30000 ms, 2026-12-10`;
    assert.equal(redact(s), `Record 7 of 7: [EMAIL], card [CARD], [PHONE], IBAN [IBAN], job ${JOB}, timeout 30000 ms, 2026-12-10`);
  });

  it("still finds an e-mail address after text() has defused the mention", () => {
    assert.equal(redact(text("to jo@example.com now")), "to [EMAIL] now");
  });

  it("breaks mentions, also as an entity, and links to issues, without a visible change", () => {
    const visible = (s) => text(s).replaceAll("\u200b", "");
    for (const s of ["&#64;octocat", "&commat;octocat", "&#x40;octocat", "closes #12", "a && b", "R&D, # 1"]) assert.equal(visible(s), s);
    for (const s of ["&#64;octocat", "&commat;octocat", "&#x40;octocat"]) assert.doesNotMatch(text(s), /&[#a-z]/, s);
    for (const t of [text, titleLine]) {
      assert.doesNotMatch(t("closes #12, fixes acme/app#3, GH-4, gh-5"), /#\d|gh-\d/i);
      for (const word of ["closes", "Fix", "fixed:", "resolves"]) assert.doesNotMatch(t(`${word} https://github.com/a/b/issues/12`), /\b(close[sd]?|fix(e[sd])?|resolve[sd]?)\b/i, word);
    }
    for (const s of ["a && b", "see https://github.com/a/b/issues/12", "https://x.test/?tid=1&fid=2", "fix the selector in a/issues"]) assert.equal(text(s), s);
  });

  it("does not treat personal data as a credential, so a fix may touch a test address", () => {
    assert.equal(hasCredential("jo@example.com"), false);
    assert.equal(hasCredential(`sk-ant-${"x".repeat(20)}`), true);
  });

  it("blanks argument values but keeps their names, also inside a JSON string", () => {
    const out = scrub({ Data: { Key: JOB, State: "Faulted", InputArguments: '{"in_Name":"Jo","in_Dry":true}', SpecificContent: { Email: "x", N: 4 }, OutputArguments: "not json" } });
    assert.deepEqual(out.Data, { Key: JOB, State: "Faulted", InputArguments: '{"in_Name":"[REDACTED]","in_Dry":true}', SpecificContent: { Email: "[REDACTED]", N: "[REDACTED]" }, OutputArguments: "[REDACTED]" });
  });

  it("knows every name under which Orchestrator and a trace return arguments and queue data", () => {
    for (const k of ["InputArguments", "OutputArguments", "SpecificContent", "SpecificData", "Output", "OutputData", "Analytics", "AnalyticsData", "inputs", "hitlTaskOutputs", "input.value"]) assert.deepEqual(scrub({ [k]: '{"Name":"Jo"}' }), { [k]: '{"Name":"[REDACTED]"}' }, k);
    for (const k of ["OutputFile", "InputArgumentsSchema", "SpecificPriorityValue", "ProcessingExceptionType", "Reference"]) assert.deepEqual(scrub({ [k]: "x" }), { [k]: "x" }, k);
  });

  it("looks inside JSON that is packed into a text, as in the attributes of a trace span", () => {
    const Attributes = JSON.stringify({ status: "Faulted", input: "Jo Berg", output: { name: "Jo Berg" }, hitlTaskInputs: [{ name: "Jo Berg" }], nested: JSON.stringify({ outputs: { name: "Jo Berg" }, step: 3 }) });
    const out = JSON.parse(scrub({ Attributes }).Attributes);
    assert.deepEqual(out, { status: "Faulted", input: "[REDACTED]", output: { name: "[REDACTED]" }, hitlTaskInputs: [{ name: "[REDACTED]" }], nested: '{"outputs":{"name":"[REDACTED]"},"step":3}' });
  });

  it("leaves logs, errors and every other field as they are", () => {
    const kept = { Info: "failed for jo@example.com", Message: "[Error] not JSON, jo@example.com", customerName: "Jo", inputTokens: 12, outputSchema: { a: "string" }, Id: 4111111111111111 };
    assert.deepEqual(scrub(kept), kept);
  });
});

describe("queue evidence", () => {
  const job = { StartTime: "2026-12-10T10:00:00Z", EndTime: "2026-12-10T10:05:00Z" };
  it("keeps only items processed inside the job's window", () => {
    const at = (t) => ({ StartProcessing: t });
    const out = correlate(job, [at("2026-12-10T09:59:00Z"), at("2026-12-10T10:03:00Z"), at("2026-12-10T09:00:00Z"), at("2026-12-10T11:00:00Z"), at(null)]);
    assert.equal(out.items.length, 2);
    assert.match(out.note, /may belong to another job/);
  });
  it("matches nothing without a start time", () => assert.deepEqual(correlate(null, [{ StartProcessing: "2026-12-10T10:03:00Z" }]).items, []));
});

/** A fake `uip` that answers from files: <FAKE_UIP>/<third argument>.json, else it fails. */
function fakeUip(answers) {
  const dir = tempDir();
  for (const [name, value] of Object.entries(answers)) writeFileSync(join(dir, `${name}.json`), typeof value === "string" ? value : JSON.stringify(value));
  writeFileSync(join(dir, "uip"), `#!/usr/bin/env bash\nf="$FAKE_UIP/$2-$3.json"; [[ -f "$f" ]] && cat "$f" && exit 0\necho '{"Result":"Failure","Message":"HTTP 404"}'; exit 1\n`);
  chmodSync(join(dir, "uip"), 0o755);
  return dir;
}
const INFO = "Date '2026-12-10' was not valid for jo@example.com";
// Stands in for the built triage CLI: the signature shows which text it was given.
const fakeTriage = posix(tempFile("cli.mjs", `import { readFileSync } from "node:fs";
const c = JSON.parse(readFileSync(process.argv[3] + "/context.json", "utf8"));
process.stdout.write(c.info.includes("jo@example.com") ? "abc123def456" : "000000000000");
`));
function gather(answers, env = {}) {
  const dir = join(tempDir(), "raw");
  const uip = fakeUip(answers);
  const r = bash("gather-evidence.sh", [dir], {
    path: uip,
    env: { JOB_KEY: JOB, PROCESS_KEY: "InvoiceEntry", FAKE_UIP: posix(uip), FAULT_INFO: INFO, LOG_TAIL: "Error: boom for jo@example.com", TRIAGE_NOTES: "", UIPATH_ACCESS: "true", QUEUE_EVIDENCE: "false", TRIAGE_CLI: fakeTriage, PROJECT_DIR: posix(tempDir()), ...env },
  });
  const files = existsSync(dir) ? readdirSync(dir) : [];
  return { code: r.code, out: r.out, files, all: files.map((f) => readFileSync(join(dir, f), "utf8")).join("\n"), json: (f) => JSON.parse(readFileSync(join(dir, f), "utf8")) };
}

describe("gather-evidence.sh", { skip: noBash }, () => {
  it("removes the argument values before it ends, and leaves the log and the error as they are", () => {
    const r = gather({ "jobs-get": { Data: { Key: JOB, InputArguments: '{"in_Mail":"ann@example.com"}', Info: "failed for jo@example.com" } }, "jobs-logs": { Data: [{ Level: "Error", Message: "row jo@example.com" }] } });
    assert.equal(r.code, 0, r.out);
    assert.doesNotMatch(r.all, /ann@example/);
    assert.equal(r.json("jobs-get.json").Data.Info, "failed for jo@example.com");
    assert.equal(r.json("jobs-logs.json").Data[0].Message, "row jo@example.com");
  });

  it("uses the flow's evidence when there is no UiPath login", () => {
    const r = gather({}, { UIPATH_ACCESS: "false" });
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(r.files.sort(), ["caller-evidence.json", "context.json"]);
    assert.equal(r.json("caller-evidence.json").log_tail, "Error: boom for jo@example.com");
  });

  it("uses the flow's evidence when the job cannot be read", () => {
    const r = gather({});
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Could not read job/);
  });

  it("computes the signature from the error text as it arrived", () => {
    const c = gather({}, { UIPATH_ACCESS: "false" }).json("context.json");
    assert.equal(c.signature, "abc123def456");
    assert.equal(c.info, INFO);
  });

  it("stops without the error text", () => assert.notEqual(gather({}, { FAULT_INFO: "" }).code, 0));

  it("captures the trace of an agent and the incidents of a flow, and neither for RPA", () => {
    const FolderKey = "b2000000-0000-4000-8000-000000000002";
    const answers = { "jobs-get": { Data: { Key: JOB, FolderKey } }, "spans-get": { Data: [{ Name: "LLM call", Status: "Error" }] }, "flow-instances": { Data: [{ ErrorMessage: "x for jo@example.com" }] } };
    const of = (uiproj, extra = {}) => {
      const project = tempDir();
      writeFiles(project, { "P/project.uiproj": JSON.stringify({ ProjectType: uiproj }), ...extra });
      return gather(answers, { PROJECT_DIR: posix(project) }).files.filter((f) => /^(traces|flow)/.test(f)).sort();
    };
    assert.deepEqual(of("Agent", { "P/agent.json": "{}" }), ["traces-spans.json"]);
    assert.deepEqual(of("Flow"), ["flow-incidents.json", "traces-spans.json"]);
    assert.deepEqual(of("Process", { "P/project.json": "{}" }), []);
  });

  it("never leaves the raw queue listings behind", () => {
    const FolderKey = "b2000000-0000-4000-8000-000000000002";
    const item = { StartProcessing: "2026-12-10T10:03:00Z", ProcessingExceptionType: "BusinessException", SpecificContent: { Applicant: "Jo" } };
    const r = gather(
      { "jobs-get": { Data: { Key: JOB, FolderKey, StartTime: "2026-12-10T10:00:00Z", EndTime: "2026-12-10T10:05:00Z" } }, "queue-items-list": { Data: [item, { ...item, StartProcessing: "2026-12-01T10:00:00Z", Reference: "other-process" }] } },
      { QUEUE_EVIDENCE: "true" },
    );
    assert.equal(r.code, 0, r.out);
    assert.ok(!r.files.some((f) => f.startsWith("queue-candidates")), r.files.join());
    const items = r.json("queue-items.json").items;
    assert.equal(items.length, 3, "one match in each of the three states");
    assert.deepEqual([items[0].ProcessingExceptionType, items[0].SpecificContent], ["BusinessException", { Applicant: "[REDACTED]" }]);
    assert.doesNotMatch(r.all, /other-process/);
  });
});

describe("daily-limit.sh", { skip: noBash }, () => {
  const limit = (env) => {
    const gh = fakeGh();
    return bash("daily-limit.sh", [], { path: gh.bin, env: { GH_TOKEN: "x", FAKE_GH_LOG: posix(gh.log), GITHUB_OUTPUT: "", GITHUB_STEP_SUMMARY: "", MAX_PER_DAY: "2", ...env } }).out;
  };
  it("stops at the limit, not before it", () => {
    assert.match(limit({ FAKE_GH_TODAY: "1" }), /limited=false/);
    assert.match(limit({ FAKE_GH_TODAY: "1\n2" }), /limited=true/);
    assert.match(limit({ FAKE_GH_TODAY: "1\n2", MAX_PER_DAY: "0" }), /limited=false/);
  });
  it("stops when the count is unknown", () => assert.match(limit({ FAKE_GH_COUNT_FAILS: "1" }), /limited=true/));
});

describe("uip-login.sh", { skip: noBash }, () => {
  /** `granted` are the scopes the application has; any other scope fails the login. */
  const login = (granted, env = {}) => {
    const dir = tempDir();
    writeFileSync(join(dir, "uip"), `#!/usr/bin/env bash
if [[ "$2" == status ]]; then echo '{"Data":{"Status":"Logged in","Organization":"o","Tenant":"t","AuthFlow":"x"}}'; exit 0; fi
while [[ $# -gt 0 ]]; do [[ "$1" == --scope ]] && scopes="$2"; shift; done
for s in $scopes; do [[ " $GRANTED " == *" $s "* ]] || { echo "Error: invalid_scope"; exit 1; }; done
`);
    chmodSync(join(dir, "uip"), 0o755);
    return bash("uip-login.sh", [], { path: dir, env: { GRANTED: granted, UIPATH_CLIENT_ID: "i", UIPATH_CLIENT_SECRET: "s", UIPATH_TENANT: "t", UIPATH_AUTHORITY: "", UIPATH_SCOPES: "", QUEUE_EVIDENCE: "false", ...env } });
  };
  const required = "OR.Jobs.Read OR.Folders.Read OR.Execution.Read OR.Monitoring.Read";
  it("falls back to the required scopes, and says so", () => {
    const r = login(required);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /::warning::/);
    assert.doesNotMatch(login(`${required} OR.Robots.Read OR.Machines.Read`).out, /::warning::/);
  });
  it("still fails without a required scope", () => {
    assert.equal(login("OR.Jobs.Read").code, 1);
    assert.equal(login(required, { QUEUE_EVIDENCE: "true" }).code, 1);
  });
});
