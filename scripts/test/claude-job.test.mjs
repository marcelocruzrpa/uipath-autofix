// What the job that hosts the model sets up around it: the sandbox, the rules and the read-only toolkit.
import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { bash, noBash, posix, ROOT, tempDir, writeFiles } from "./helpers.mjs";

/** Stand-ins for programs: {name: bash script}. Returns the folder to put first on PATH. */
function programs(scripts) {
  const dir = tempDir();
  for (const [name, body] of Object.entries(scripts)) {
    writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  }
  return dir;
}

describe("run-claude.sh", { skip: noBash }, () => {
  /** Runs a phase with a toolkit copy and a stand-in `claude` that does `during`. */
  function phase(name, during = "", env = {}) {
    const toolkit = join(tempDir(), "toolkit");
    mkdirSync(toolkit);
    for (const d of ["scripts", "prompts", "schemas"]) cpSync(join(ROOT, d), join(toolkit, d), { recursive: true });
    const cwd = tempDir();
    writeFiles(cwd, { ".autofix/diagnose.json": "{}" });
    const path = programs({ claude: `printf '%s\\n' "$@" > "$ARGS"\n${during}\necho '{"structured_output":{},"num_turns":1}'` });
    const args = join(cwd, "args.txt");
    const r = bash("run-claude.sh", [name], {
      cwd,
      path,
      env: { TOOLKIT_DIR: posix(toolkit), ARGS: posix(args), MODEL: "m", EFFORT: "high", MAX_TURNS: "1", BUDGET_USD: "1", JOB_KEY: "j", PROCESS_KEY: "p", MODE: "fix", ANTHROPIC_API_KEY: "x", PROTECTED_PATHS: "", GITHUB_OUTPUT: "", ...env },
    });
    const all = existsSync(args) ? readFileSync(args, "utf8").split("\n") : [];
    return { ...r, toolkit, args: all, denied: all.slice(all.indexOf("--disallowedTools") + 1), script: readFileSync(join(toolkit, "scripts", "run-claude.sh"), "utf8") };
  }
  const original = readFileSync(join(ROOT, "scripts", "run-claude.sh"), "utf8");

  it("refuses every option of uip that writes a file to a path of the model's choice", () => {
    const { denied, code, out } = phase("diagnose");
    assert.equal(code, 0, out);
    for (const option of ["--destination", "-d", "--output-dir", "--log-file"]) assert.ok(denied.includes(`Bash(uip * ${option}*)`), option);
    for (const command of ["* --export*", "*attachments*download*", "*healing-data*"]) assert.ok(denied.includes(`Bash(uip or ${command})`), command);
    assert.ok(phase("fix").denied.includes("Bash"), "no shell at all in the fix phase");
  });

  it("lets tee and mkdir write under .local/investigations only", () => {
    const { denied, code, out } = phase("diagnose");
    assert.equal(code, 0, out);
    for (const rule of ["tee .local/investigations/* *", "tee -a .local/investigations/* *", "mkdir -p .local/investigations* *", "tee *..*", "mkdir *..*"]) {
      assert.ok(denied.includes(`Bash(${rule})`), rule);
    }
  });

  it("stops the edit of each file that the publish check refuses, in every phase", async () => {
    const { PROTECTED_FILES } = await import("../check-staged.mjs");
    for (const name of ["diagnose", "fix", "repair"]) {
      const { denied, code, out } = phase(name);
      assert.equal(code, 0, out);
      const edits = new Set(denied.filter((r) => r.startsWith("Edit(./**/")).map((r) => r.slice("Edit(./**/".length, -1).toLowerCase()));
      for (const file of PROTECTED_FILES) assert.ok(edits.has(file), `${name}: ${file}`);
    }
  });

  it("passes the effort on in every phase", () => {
    for (const name of ["diagnose", "fix", "repair"]) {
      const { args, code, out } = phase(name);
      assert.equal(code, 0, out);
      assert.equal(args[args.indexOf("--effort") + 1], "high", name);
    }
  });

  it("runs at Claude Code's own effort when the workflow sets none, as the v2.0.0 workflow does", () => {
    for (const name of ["diagnose", "repair"]) {
      const { args, code, out } = phase(name, "", { EFFORT: "" });
      assert.equal(code, 0, out);
      assert.ok(args.includes("--model") && !args.includes("--effort"), name);
    }
  });

  it("keeps the toolkit read-only while the model works, and lets the runner clean up afterwards", () => {
    const r = phase("diagnose", `echo planted > "$TOOLKIT_DIR/scripts/run-claude.sh" || echo "refused" >&2`);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /refused/);
    assert.equal(r.script, original);
    writeFileSync(join(r.toolkit, "scripts", "run-claude.sh"), "writable again");
  });
});

describe("install-sandbox.sh", { skip: noBash }, () => {
  // `command -v` has to miss the real programs of this machine, so PATH holds only what the script uses.
  function install({ have = [], hosted = true, aptFails = false }) {
    const log = join(tempDir(), "sudo.log");
    writeFileSync(log, "");
    const dir = programs({
      uname: "echo Linux",
      sudo: `echo "$*" >> "$LOG"\n${aptFails ? "exit 1" : `for p in "$@"; do case "$p" in socat|bubblewrap) touch "$HAVE/$p";; esac; done`}`,
    });
    const state = tempDir();
    for (const p of have) writeFileSync(join(state, p), "");
    const wrapper = `command() { [[ "$1" == -v ]] || { builtin command "$@"; return; }; case "$2" in bwrap) [[ -e "$HAVE/bubblewrap" ]];; socat) [[ -e "$HAVE/socat" ]];; *) builtin command "$@";; esac; }; bwrap() { echo bubblewrap 1; }; export -f command bwrap`;
    const env = join(tempDir(), "env.sh");
    writeFileSync(env, `${wrapper}\n`);
    const r = bash("install-sandbox.sh", [], { path: dir, env: { BASH_ENV: posix(env), LOG: posix(log), HAVE: posix(state), RUNNER_ENVIRONMENT: hosted ? "github-hosted" : "self-hosted" } });
    return { ...r, sudo: readFileSync(log, "utf8") };
  }

  it("installs only what is missing", () => {
    const r = install({ have: ["bubblewrap"] });
    assert.equal(r.code, 0, r.out);
    assert.match(r.sudo, /apt-get install .* socat$/m);
    assert.doesNotMatch(r.sudo, /bubblewrap/);
    assert.match(r.out, /sandbox: .*socat installed/);
    assert.doesNotMatch(install({ have: ["bubblewrap", "socat"] }).sudo, /apt-get/);
  });

  it("does not change a runner that stays, and says what is missing", () => {
    const r = install({ hosted: false });
    assert.equal(r.code, 0, r.out);
    assert.equal(r.sudo, "");
    assert.match(r.out, /::error title=Claude cannot start::bubblewrap is missing/);
  });

  it("goes on with a warning when the installation fails", () => {
    const r = install({ have: ["bubblewrap"], aptFails: true });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /::warning title=Claude cannot run commands::socat is missing/);
  });
});

describe("uipath-autofix.yml", () => {
  const workflow = readFileSync(join(ROOT, ".github", "workflows", "uipath-autofix.yml"), "utf8");
  const after = (marker) => workflow.slice(workflow.indexOf(marker), workflow.indexOf(marker) + 700);

  it("uploads the captures only when the step that removes the personal data has finished", () => {
    assert.match(after("- name: Gather evidence"), /^- name: Gather evidence\n\s+id: evidence\n/);
    assert.match(after("- name: Upload evidence and decision"), /^.*\n\s+if: always\(\) && steps\.evidence\.outcome == 'success'\n/);
  });

  // needs.*.result is 'cancelled' for both; only cancelled() tells a stopped run from a time limit.
  it("publishes nothing for a run that somebody stopped, but what was found until a time limit", () => {
    assert.match(after("\n  publish:\n"), /if: >-\n\s+!cancelled\(\)\n\s+&& needs\.triage/);
    assert.match(workflow, /CLAUDE_RESULT: \$\{\{ needs\.claude\.result \}\}/);
  });

  it("makes the toolkit writable again as the last step of both jobs with Claude", () => {
    for (const [job, next] of [["claude", "validate"], ["repair", "revalidate"]]) {
      const steps = workflow.slice(workflow.indexOf(`\n  ${job}:\n`), workflow.indexOf(`\n  ${next}:\n`)).split("\n      - ");
      assert.match(steps.at(-1), /^name: Make the toolkit writable again\n\s+if: always\(\)\n\s+run: .*chmod -R u\+w toolkit/, job);
    }
  });
});
