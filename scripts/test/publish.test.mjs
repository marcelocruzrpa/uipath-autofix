// publish.sh is the only script that writes to the repository, so its branches are driven
// here against a local bare remote, with a fake `gh` that records what would be sent.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { bash, fakeGh, git, hasPython, noBash, posix, tempDir, tempFile, tempRepo, TOOLKIT, writeFiles } from "./helpers.mjs";

const XAML = (label) =>
  `<Activity x:Class="Main" xmlns="http://schemas.microsoft.com/netfx/2009/xaml/activities" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"><Sequence DisplayName="${label}" /></Activity>`;
const GOOD_PATCH = ["diff --git a/Main.xaml b/Main.xaml", "index 1111111..2222222 100644", "--- a/Main.xaml", "+++ b/Main.xaml", "@@ -1 +1 @@", `-${XAML("old")}`, `+${XAML("new")}`, ""].join("\n");
const BAD_PATCH = ["diff --git a/tools/run.ps1 b/tools/run.ps1", "new file mode 100644", "index 0000000..2222222", "--- /dev/null", "+++ b/tools/run.ps1", "@@ -0,0 +1 @@", "+calc.exe", ""].join("\n");
const SIG = "abc123def456";
const BRANCH = `autofix/invoicebot/${SIG}-42-1`;
const DIAGNOSIS = { is_code_fix: true, confidence: "high", root_cause: "Selector changed.", evidence: [], proposed_changes: [{ file: "Main.xaml", change: "Update the selector" }], summary_md: "" };

const skip = noBash || (hasPython ? false : "python is not available for the XML check");

/** Run publish.sh in a fresh repository. `autofix` are the files in .autofix/; returns what happened. */
function publish({ autofix = {}, env = {}, open = "", merged = "", prCreateFails = false, before = () => {} }) {
  const repo = tempRepo({ "Main.xaml": `${XAML("old")}\n` });
  const remote = tempDir();
  git(remote, ["init", "-q", "--bare"]);
  git(repo, ["remote", "add", "origin", posix(remote)]);
  writeFiles(repo, Object.fromEntries(Object.entries(autofix).map(([k, v]) => [`.autofix/${k}`, typeof v === "string" ? v : JSON.stringify(v)])));
  before(remote, repo);
  const gh = fakeGh();
  const output = tempFile("output", "");
  const r = bash("publish.sh", [], {
    cwd: repo,
    path: gh.bin,
    env: {
      GH_TOKEN: "x",
      TOOLKIT_DIR: TOOLKIT,
      JOB_KEY: "a1000000-0000-4000-8000-000000000001",
      PROCESS_KEY: "InvoiceBot",
      SIGNATURE: SIG,
      TIER: "sonnet",
      RUN_URL: "https://example.test/run/42",
      BASE_BRANCH: "main",
      GITHUB_REPOSITORY: "acme/invoice-bot",
      GITHUB_SERVER_URL: "https://github.com",
      GITHUB_RUN_ID: "42",
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_STEP_SUMMARY: "",
      GITHUB_OUTPUT: posix(output),
      FAKE_GH_LOG: posix(gh.log),
      FAKE_GH_OPEN: open,
      FAKE_GH_MERGED: merged,
      FAKE_GH_PR_CREATE_FAILS: prCreateFails === true ? "1" : prCreateFails || "",
      RETRY_PAUSE: "0",
      ...env,
    },
  });
  const calls = gh.calls();
  const read = (f) => (existsSync(join(repo, ".autofix", f)) ? readFileSync(join(repo, ".autofix", f), "utf8") : null);
  return {
    code: r.code,
    out: r.out,
    calls,
    call: (prefix) => calls.find((c) => c.startsWith(prefix)),
    pushed: git(remote, ["branch", "--list", "--format=%(refname:short)"]).split("\n").filter(Boolean),
    remote,
    body: read("body.md"),
    comment: read("comment.md"),
    /** What the waiting flow gets to see. */
    result: readFileSync(output, "utf8").match(/^result=(.*)$/m)?.[1],
    resultFile: read("result.txt"),
  };
}

const fixRun = { "diagnose.json": DIAGNOSIS, "diagnose-run.json": { num_turns: 9, total_cost_usd: 0.4 }, "fix.patch": GOOD_PATCH };
const fixEnv = { ACTION: "fix", HAS_PATCH: "true", VALIDATION: "ok", STUDIO: "passed" };

describe("publish.sh", { skip }, () => {
  it("opens no pull request for a fix that does not build, and says why", () => {
    const report = "InvoiceEntry: the build failed.\n- Main.xaml: BC30456: 'X' is not a member of 'Date'.";
    const r = publish({ autofix: { ...fixRun, "fix.json": { summary: "s", caveats: [] }, "studio.txt": report }, env: { ...fixEnv, STUDIO: "failed" } });
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(r.pushed, []);
    assert.equal(r.call("pr|create|"), undefined);
    assert.match(r.call("issue|create|"), /fix-attempted/);
    assert.match(r.body, /the project does not pass UiPath's check with it/);
    assert.match(r.body, /BC30456/);
  });

  it("opens no pull request when the project check did not finish", () => {
    for (const STUDIO of ["", "cancelled"]) {
      const r = publish({ autofix: { ...fixRun, "fix.json": { summary: "s", caveats: [] } }, env: { ...fixEnv, STUDIO } });
      assert.deepEqual(r.pushed, [], STUDIO);
      assert.match(r.body, /the project check did not finish/);
    }
  });

  it("says in the pull request when there was nothing to build", () => {
    const r = publish({ autofix: fixRun, env: { ...fixEnv, STUDIO: "skipped" } });
    assert.deepEqual(r.pushed, [BRANCH]);
    assert.match(r.body, /Not checked: no changed file belongs to a UiPath project/);
    assert.match(r.body, /It was not checked in CI/);
  });

  it("uses the branch the caller waits for, as a draft when asked", () => {
    const r = publish({ autofix: fixRun, env: { ...fixEnv, PR_BRANCH: "fix/a1000000-0000-4000-8000-000000000001", DRAFT_PR: "true" } });
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(r.pushed, ["fix/a1000000-0000-4000-8000-000000000001"]);
    assert.match(r.call("pr|create|"), /--head\|fix\/a1000000-0000-4000-8000-000000000001\|.*--draft\|/);
  });

  it("replaces a leftover branch, but never one with an open pull request", () => {
    const PR_BRANCH = "fix/job";
    const leftover = (remote, repo) => git(repo, ["push", "-q", posix(remote), `HEAD:refs/heads/${PR_BRANCH}`]);
    const replaced = publish({ autofix: fixRun, env: { ...fixEnv, PR_BRANCH }, before: leftover });
    assert.equal(replaced.code, 0, replaced.out);
    assert.match(git(replaced.remote, ["show", "--format=%s", "--name-only", PR_BRANCH]), /^fix\(InvoiceBot\)/);
    const kept = publish({ autofix: fixRun, env: { ...fixEnv, PR_BRANCH, FAKE_GH_BRANCH_PR: "7" }, before: leftover });
    assert.equal(kept.code, 0, kept.out);
    assert.match(git(kept.remote, ["show", "--format=%s", "--name-only", PR_BRANCH]), /^base/);
    assert.match(kept.call("pr|comment|"), /pr\|comment\|7\|/);
  });

  it("refuses a branch name outside its own prefixes", () => {
    for (const PR_BRANCH of ["main", "fix/../main", "refs/heads/main", "fix/", "fix//x", "fix/x y", "fix/a/"]) {
      const r = publish({ autofix: fixRun, env: { ...fixEnv, PR_BRANCH } });
      assert.equal(r.code, 1, PR_BRANCH);
      assert.deepEqual(r.pushed, []);
    }
  });

  it("pushes a validated fix on its own branch and opens a pull request", () => {
    const r = publish({ autofix: fixRun, env: fixEnv });
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(r.pushed, [BRANCH]);
    assert.equal(git(r.remote, ["show", "--name-only", "--format=%s", BRANCH]).trim(), "fix(InvoiceBot): Selector changed.\n\nMain.xaml");
    const pr = r.call("pr|create|");
    assert.match(pr, /--title\|fix\(InvoiceBot\): Selector changed\.\|/);
    assert.match(pr, /--label\|uipath-autofix\|--label\|model:sonnet\|/);
    assert.ok(r.body.startsWith(`<!-- autofix-signature: ${SIG} -->`), "the body starts with the marker find-thread.sh matches");
    assert.match(r.out, /Opened PR: https:\/\/github\.test\/acme\/invoice-bot\/pull\/7/);
    assert.equal(r.call("issue|"), undefined);
  });

  it("hands the fix over in an issue when the pull request cannot be opened", () => {
    const r = publish({ autofix: fixRun, env: fixEnv, prCreateFails: true });
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(r.pushed, [BRANCH], "the branch is still there to open the pull request from");
    const issue = r.call("issue|create|");
    assert.match(issue, /--label\|uipath-autofix:investigate\|--label\|uipath-autofix:fix-attempted\|/);
    assert.match(r.body, /A fix is ready, but the pull request could not be opened/);
    assert.ok(r.body.includes(`https://github.com/acme/invoice-bot/compare/main...${BRANCH}?expand=1`));
    assert.match(r.out, /Opened issue/);
  });

  // Seen live on 2026-12-17: pull request 43 without labels, and issue 44 that said there was none.
  it("keeps a pull request that GitHub opened before it failed, and adds the labels", () => {
    for (const env of [{}, { PR_BRANCH: "fix/a1000000-0000-4000-8000-000000000001" }]) {
      const r = publish({ autofix: fixRun, env: { ...fixEnv, ...env }, prCreateFails: "labels", open: "9\tissue\tfalse" });
      assert.equal(r.code, 0, r.out);
      assert.equal(r.result, "pr-7");
      assert.match(r.call("pr|list|"), env.PR_BRANCH ? /--head\|fix\/a1000000/ : /--head\|autofix\/invoicebot/);
      assert.equal(r.call("api|repos/{owner}/{repo}/issues/7/labels|"), "api|repos/{owner}/{repo}/issues/7/labels|-f|labels[]=uipath-autofix|-f|labels[]=model:sonnet|");
      assert.equal(r.call("issue|create|"), undefined);
      assert.equal(r.call("issue|comment|"), undefined);
      assert.match(r.call("issue|edit|"), /^issue\|edit\|9\|--add-label\|uipath-autofix:fix-attempted\|/);
    }
    const unlabelled = publish({ autofix: fixRun, env: { ...fixEnv, TIER: "", FAKE_GH_LABELS_FAIL: "1" }, prCreateFails: "labels" });
    assert.equal(unlabelled.result, "pr-7", "the fix is not lost when the labels can't be added");
    assert.equal(unlabelled.calls.filter((c) => c === "api|repos/{owner}/{repo}/issues/7/labels|-f|labels[]=uipath-autofix|").length, 3);
    assert.match(unlabelled.out, /::warning::pull request \S+\/pull\/7 has no label/);
  });

  it("never takes a pull request from a fork for its own, whatever its branch is called", () => {
    const PR_BRANCH = "fix/job";
    const before = publish({ autofix: fixRun, env: { ...fixEnv, PR_BRANCH, FAKE_GH_BRANCH_PR: "66", FAKE_GH_FORK_PR: "1" } });
    assert.equal(before.result, "pr-7", "an older one does not stop the fix");
    const after = publish({ autofix: fixRun, env: { ...fixEnv, PR_BRANCH, FAKE_GH_FORK_PR: "1" }, prCreateFails: "labels" });
    assert.equal(after.result, "issue-8");
    assert.equal(after.call("api|repos/{owner}/{repo}/issues/7/labels|"), undefined);
    // After a failed gh pr create, the pull request must also hold the commit that was just pushed.
    const commit = git(after.remote, ["rev-parse", PR_BRANCH]).trim();
    assert.ok(after.calls.filter((c) => c.startsWith("pr|list|")).at(-1).includes(`.headRefOid == "${commit}"`));
  });

  it("only comments when an open pull request already tracks the fault", () => {
    const r = publish({ autofix: fixRun, env: fixEnv, open: "5\tpr\tfalse" });
    assert.equal(r.code, 0, r.out);
    assert.match(r.call("pr|comment|"), /^pr\|comment\|5\|/);
    assert.deepEqual(r.pushed, []);
    assert.match(r.comment, /Seen again/);
    assert.equal(r.call("pr|create|"), undefined);
  });

  it("opens the pull request next to an issue that only held a diagnosis, and marks the issue", () => {
    const r = publish({ autofix: fixRun, env: fixEnv, open: "9\tissue\tfalse" });
    assert.equal(r.code, 0, r.out);
    assert.ok(r.call("pr|create|"));
    assert.match(r.body, /\nRelated: #9\n/);
    assert.match(r.call("issue|edit|"), /^issue\|edit\|9\|--add-label\|uipath-autofix:fix-attempted\|/);
  });

  it("comments on a recently merged fix instead of opening a new thread when Claude was skipped", () => {
    const r = publish({ autofix: { "decision.json": { decision: { reason: "fix · sonnet" } } }, env: { ACTION: "fix" }, merged: "3" });
    assert.equal(r.code, 0, r.out);
    assert.match(r.call("pr|comment|"), /^pr\|comment\|3\|/);
    assert.match(r.comment, /after this fix was merged/);
    assert.match(r.comment, /Decision: fix · sonnet/);
    assert.equal(r.call("issue|create|"), undefined);
  });

  it("does not count a run that Claude never started as a fix attempt, so the next fault tries again", () => {
    const refused = { "diagnose-run.json": { is_error: true, result: "invalid x-api-key", num_turns: 1, total_cost_usd: 0 } };
    const fresh = publish({ autofix: refused, env: { ACTION: "fix" } });
    assert.equal(fresh.code, 0, fresh.out);
    assert.doesNotMatch(fresh.call("issue|create|"), /fix-attempted/);
    assert.match(fresh.body, /Claude could not run/);
    assert.equal(publish({ autofix: refused, env: { ACTION: "fix" }, open: "9\tissue\tfalse" }).call("issue|edit|"), undefined);
    assert.doesNotMatch(publish({ autofix: { "diagnose-run.json": "" }, env: { ACTION: "fix" } }).call("issue|create|"), /fix-attempted/);
  });

  it("counts a run that reached its time limit, because the next one would cost the same again", () => {
    for (const autofix of [{ "diagnose-run.json": "" }, {}]) {
      const r = publish({ autofix, env: { ACTION: "fix", CLAUDE_RESULT: "cancelled" } });
      assert.equal(r.result, "issue-8");
      assert.match(r.call("issue|create|"), /fix-attempted/);
      assert.match(r.body, /time limit/);
    }
  });

  it("gives the reason of this run in the comment on an older issue, and only there", () => {
    const failed = { ...fixRun, "fix.json": { summary: "s", caveats: [] }, "studio.txt": "Main.xaml: BC30456" };
    const onIssue = publish({ autofix: failed, env: { ...fixEnv, STUDIO: "failed" }, open: "9\tissue\tfalse" });
    assert.match(onIssue.comment, /Why there is no PR[^]*does not pass UiPath's check[^]*BC30456[^]*fix\.patch/);
    const refused = { "diagnose-run.json": { is_error: true, result: "Credit balance is too low", total_cost_usd: 0 } };
    assert.match(publish({ autofix: refused, env: { ACTION: "fix" }, open: "9\tissue\tfalse" }).comment, /Claude could not run: `Credit balance is too low`/);
    const comment = (autofix, env = {}) => publish({ autofix, env: { ACTION: "fix", ...env }, open: "9\tissue\tfalse" }).comment;
    for (const c of [comment({}, { CLAUDE_RESULT: "cancelled" }), comment({ "diagnose-run.json": { subtype: "error_max_turns", total_cost_usd: 2 } })]) assert.match(c, /turn, budget or time limit/);
    const diagnosed = { "diagnose.json": DIAGNOSIS, "diagnose-run.json": { total_cost_usd: 0.2 } };
    assert.match(comment(diagnosed, { CLAUDE_RESULT: "cancelled" }), /Claude did not finish the fix/);
    assert.match(comment({ ...diagnosed, "fix-run.json": { subtype: "error_max_turns" } }), /Claude did not finish the fix/);
    assert.doesNotMatch(comment(diagnosed), /did not finish/);
    const onPr = publish({ autofix: failed, env: { ...fixEnv, STUDIO: "failed" }, open: "5\tpr\tfalse" });
    assert.doesNotMatch(onPr.comment, /Why there is no PR/);
    const again = publish({ autofix: { "decision.json": { decision: { reason: "fix" } } }, env: { ACTION: "fix" }, open: "9\tissue\ttrue" });
    assert.match(again.comment, /Run: \S+\n$/);
  });

  it("counts an attempt that cost something but ended without a diagnosis", () => {
    const r = publish({ autofix: { "diagnose-run.json": { subtype: "error_max_turns", num_turns: 40, total_cost_usd: 2.9 } }, env: { ACTION: "fix" } });
    assert.match(r.call("issue|create|"), /fix-attempted/);
  });

  it("opens a new thread after a merged fix when Claude did run", () => {
    const r = publish({ autofix: fixRun, env: fixEnv, merged: "3" });
    assert.equal(r.code, 0, r.out);
    assert.ok(r.call("pr|create|"));
    assert.equal(r.call("pr|comment|"), undefined);
  });

  it("opens an issue that says why when the patch is rejected, and pushes nothing", () => {
    const r = publish({ autofix: { ...fixRun, "fix.patch": BAD_PATCH }, env: fixEnv });
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(r.pushed, []);
    assert.ok(r.call("issue|create|"));
    assert.match(r.body, /### Why there is no PR/);
    assert.match(r.body, /tools\/run\.ps1: file type not allowed/);
  });

  it("opens a diagnosis-only issue in investigate mode, without the fix-attempted label", () => {
    const r = publish({ autofix: { "diagnose.json": { ...DIAGNOSIS, is_code_fix: false }, "diagnose-run.json": { num_turns: 5, total_cost_usd: 0.2 } }, env: { ACTION: "investigate" } });
    assert.equal(r.code, 0, r.out);
    const issue = r.call("issue|create|");
    assert.match(issue, /--title\|\[autofix\] InvoiceBot: Selector changed\.\|/);
    assert.doesNotMatch(issue, /fix-attempted/);
    assert.match(r.body, /Investigation of a faulted UiPath job/);
  });

  it("comments on the issue that already tracks the fault and does not repeat a fix attempt label", () => {
    const r = publish({ autofix: { "diagnose.json": DIAGNOSIS, "diagnose-run.json": { num_turns: 5, total_cost_usd: 0.2 } }, env: { ACTION: "investigate" }, open: "9\tissue\ttrue" });
    assert.equal(r.code, 0, r.out);
    assert.match(r.call("issue|comment|"), /^issue\|comment\|9\|/);
    assert.equal(r.call("issue|edit|"), undefined);
  });
});

// The FaultTriage flow reads only this, as the name of an artifact: result-<kind>-<number>.
describe("publish.sh reports how the run ended", { skip }, () => {
  const diagnosed = { "diagnose.json": DIAGNOSIS, "diagnose-run.json": { num_turns: 5, total_cost_usd: 0.2 } };
  const skipped = { "decision.json": { decision: { reason: "fix · sonnet" } } };   // Claude did not run
  const reports = (expected, options) => {
    const r = publish(options);
    assert.equal(r.code, 0, r.out);
    assert.equal(r.result, expected, r.out);
    assert.equal(r.resultFile, `${expected}\n`);
  };

  it("pr: a new pull request", () => reports("pr-7", { autofix: fixRun, env: fixEnv }));
  it("issue: a new issue", () => reports("issue-8", { autofix: diagnosed, env: { ACTION: "investigate" } }));
  it("issue: a fix that could not become a pull request", () => reports("issue-8", { autofix: fixRun, env: fixEnv, prCreateFails: true }));
  it("issue: a fix attempt that failed for an issue that is already open", () =>
    reports("issue-9", { autofix: fixRun, env: { ...fixEnv, STUDIO: "failed" }, open: "9\tissue\tfalse" }));
  it("comment: the same fault again, on an open pull request", () => reports("comment-5", { autofix: skipped, env: { ACTION: "fix" }, open: "5\tpr\tfalse" }));
  it("comment: the same fault again, on an open issue", () => reports("comment-9", { autofix: skipped, env: { ACTION: "fix" }, open: "9\tissue\ttrue" }));
  it("merged: the fault is back after its fix was merged", () => reports("merged-3", { autofix: skipped, env: { ACTION: "fix" }, merged: "3" }));

  it("merged: also when an older issue is still open", () => reports("merged-3", { autofix: skipped, env: { ACTION: "fix" }, open: "9\tissue\ttrue", merged: "3" }));
  it("issue: Claude could not run, each time", () => reports("issue-9", { autofix: { "diagnose-run.json": { is_error: true, total_cost_usd: 0 } }, env: { ACTION: "fix" }, open: "9\tissue\tfalse" }));

  it("nothing when the run failed", () => {
    const r = publish({ autofix: fixRun, env: { ...fixEnv, PR_BRANCH: "main" } });
    assert.equal(r.code, 1);
    assert.equal(r.result, undefined);
    assert.equal(r.resultFile, null);
  });
});

describe("find-thread.sh", { skip: noBash }, () => {
  const find = ({ signature = SIG, open = "", merged = "" }) => {
    const gh = fakeGh();
    const r = bash("find-thread.sh", [], { path: gh.bin, env: { SIGNATURE: signature, GITHUB_OUTPUT: "", FAKE_GH_LOG: posix(gh.log), FAKE_GH_OPEN: open, FAKE_GH_MERGED: merged } });
    return { ...r, calls: gh.calls() };
  };

  it("asks for the labelled threads and matches the exact marker line", () => {
    const r = find({});
    assert.equal(r.code, 0, r.out);
    assert.match(r.calls[0], /^api\|--paginate\|repos\/\{owner\}\/\{repo\}\/issues\?state=open&labels=uipath-autofix&per_page=100\|--jq\|/);
    assert.ok(r.calls[0].includes(`startswith("<!-- autofix-signature: ${SIG} -->")`), r.calls[0]);
    assert.match(r.out, /^pr=\nissue=\nmerged_pr=\nfix_attempted=false\n$/);
  });

  it("reports the newest open pull request and issue, and whether a fix was attempted", () => {
    const r = find({ open: "12\tpr\tfalse\n9\tissue\ttrue\n4\tissue\tfalse" });
    assert.match(r.out, /^pr=12\nissue=9\nmerged_pr=\nfix_attempted=true\n$/);
    assert.equal(r.calls.length, 1, "an open pull request makes the merged lookup unnecessary");
  });

  it("falls back to a fix merged in the last days", () => {
    const r = find({ merged: "3\n2" });
    assert.match(r.out, /^pr=\nissue=\nmerged_pr=3\nfix_attempted=false\n$/);
    assert.match(r.calls[1], /issues\?state=closed&labels=uipath-autofix&since=\d{4}-\d\d-\d\dT/);
  });

  it("refuses a signature that is not the expected shape", () => {
    const r = find({ signature: 'x" | halt_error' });
    assert.equal(r.code, 1);
    assert.equal(r.calls.length, 0);
  });
});
