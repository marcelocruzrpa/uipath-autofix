#!/usr/bin/env node
// Read the results of `uip rpa analyze` and `uip rpa pack` for one project.
//   usage: studio-verdict.mjs <project> <analyze exit> <analyze.json> <pack exit> <pack.json>
//   stdout: a short report; exit 0 = passed, 1 = failed
//
// The exit code alone is not a verdict: analyze exits 0 with Data.Success true even when a
// compile error is among its findings, so the error counts are read as well. Anything that
// cannot be read counts as a failure.
import { readFileSync } from "node:fs";

const read = (path) => {
  try {
    return JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, ""));
  } catch {
    return null;
  }
};

/** File names only: findings carry absolute runner paths. */
const file = (p) => String(p ?? "").split(/[\\/]/).at(-1);
const line = (s) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 400);

export function verdict(project, analyzeExit, analyze, packExit, pack) {
  const problems = [];
  const summary = analyze?.Data?.Summary;
  if (!summary || analyze.Data.Success !== true || analyzeExit !== 0) {
    problems.push(`analyze failed: ${line(analyze?.Message) || `no readable result (exit ${analyzeExit})`}`);
  }
  for (const f of analyze?.Data?.Findings ?? []) {
    if (/^(error|critical)$/i.test(f.Level)) problems.push(`${file(f.FilePath)}: ${line(f.Description)}${f.ErrorCode && f.ErrorCode !== "ERROR" ? ` (${f.ErrorCode})` : ""}`);
  }
  if (problems.length === 0 && (summary.Error > 0 || summary.Critical > 0)) problems.push(`analyze reported ${summary.Error} errors and ${summary.Critical} critical findings`);
  if (packExit !== 0 || pack?.Data?.Success !== true) problems.push(line(pack?.Message) || `pack failed: no readable result (exit ${packExit})`);
  const name = project === "." ? "the project" : project;
  if (problems.length === 0) return { ok: true, text: `${name}: analyze found no errors (${summary.Warning ?? 0} warnings), and the project packs.` };
  return { ok: false, text: [`${name}: the build failed.`, ...[...new Set(problems)].slice(0, 30).map((p) => `- ${p}`)].join("\n") };
}

if (process.argv[1]?.endsWith("studio-verdict.mjs")) {
  const [, , project, analyzeExit, analyzeFile, packExit, packFile] = process.argv;
  const v = verdict(project, Number(analyzeExit), read(analyzeFile), Number(packExit), read(packFile));
  console.log(v.text);
  process.exit(v.ok ? 0 : 1);
}
