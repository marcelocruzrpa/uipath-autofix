#!/usr/bin/env node
// Check a Python project without running any of it: syntax errors and undefined names.
//   usage: python-check.mjs <folder>      stdout: a result in the shape of uip's validators
//
// Packing would prove less: it only bundles files, and a fix cannot change the metadata it
// reads. Running or importing the code is out of the question, because the model wrote part
// of it. `--isolated` ignores the project's own ruff settings, so a fix cannot relax the check.
import { spawnSync } from "node:child_process";
import { relative, resolve } from "node:path";

const RULES = "E9,F63,F7,F82"; // syntax, broken comparisons and statements, undefined names

export function toResult(findings, dir) {
  const errors = findings.map((f) => `${relative(resolve(dir), f.filename).replace(/\\/g, "/")}: ${f.message} (${f.code ?? "syntax"})`);
  return errors.length ? { Result: "Failure", Data: { Errors: errors } } : { Result: "Success" };
}

if (process.argv[1]?.endsWith("python-check.mjs")) {
  const dir = process.argv[2];
  const r = spawnSync("ruff", ["check", "--isolated", "--no-cache", "--no-respect-gitignore", "--select", RULES, "--output-format", "json", dir], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  // 0 = clean, 1 = findings. Anything else prints no result, and the verdict treats that as a failure.
  if (r.status !== 0 && r.status !== 1) {
    console.error(r.error?.message ?? r.stderr);
    process.exit(2);
  }
  console.log(JSON.stringify(toResult(JSON.parse(r.stdout), dir)));
}
