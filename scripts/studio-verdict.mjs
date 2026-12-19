#!/usr/bin/env node
// Read the results of UiPath's checks for one project.
//   usage: studio-verdict.mjs rpa <project> <analyze exit> <analyze.json> <pack exit> <pack.json> [<analyze.json of the original>]
//          studio-verdict.mjs <kind> <project> <before> <after>      prefixes of <x>.json, <x>-extra.json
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

/** The error findings of an analyze result, as texts that can be compared. */
const analyzeErrors = (analyze) =>
  (analyze?.Data?.Findings ?? [])
    .filter((f) => /^(error|critical)$/i.test(f?.Level))
    .map((f) => `${file(f.FilePath)}: ${line(f.Description)}${f.ErrorCode && f.ErrorCode !== "ERROR" ? ` (${f.ErrorCode})` : ""}`);

/**
 * `base` is the analyze result of the project before the fix, when there is one. A project can
 * carry analyzer errors and still run, so only the errors that the fix adds count. A pack that
 * fails always counts: a project that does not compile was never published.
 */
export function buildVerdict(project, analyzeExit, analyze, packExit, pack, base = null) {
  const problems = [];
  const summary = analyze?.Data?.Summary;
  if (!summary || analyze.Data.Success !== true || analyzeExit !== 0) {
    problems.push(`analyze failed: ${line(analyze?.Message) || `no readable result (exit ${analyzeExit})`}`);
  }
  const errors = analyzeErrors(analyze);
  const left = analyzeErrors(base);
  const old = [];
  for (const e of errors) {
    const i = left.indexOf(e);
    if (i < 0) problems.push(e);
    else old.push(...left.splice(i, 1));
  }
  if (problems.length === 0 && errors.length === 0 && (summary.Error > 0 || summary.Critical > 0)) problems.push(`analyze reported ${summary.Error} errors and ${summary.Critical} critical findings`);
  if (packExit !== 0 || pack?.Data?.Success !== true) problems.push(line(pack?.Message) || `pack failed: no readable result (exit ${packExit})`);
  const name = project === "." ? "the project" : project;
  const list = (items) => [...new Set(items)].slice(0, 30).map((p) => `- ${p}`);
  if (problems.length) return { ok: false, text: [`${name}: the build failed.`, ...list(problems)].join("\n") };
  const text = [`${name}: analyze found no ${old.length ? "new " : ""}errors (${summary.Warning ?? 0} warnings), and the project packs.`];
  if (old.length) text.push("These errors were there before the fix:", ...list(old));
  return { ok: true, text: text.join("\n") };
}

/** The errors a validator reported, as texts that can be compared; null when its result is unreadable. */
export function validationErrors(result) {
  if (!result || typeof result !== "object") return null;
  if (result.Result === "Success") return [];
  if (Array.isArray(result.Data?.Errors) && result.Data.Errors.length) return result.Data.Errors.map(line);
  // The flow validator lists its findings in a text, one "- [error] ..." line each.
  const listed = [...String(result.Instructions ?? "").matchAll(/^\s*- \[error\] (.+)$/gm)].map((m) => line(m[1]));
  if (listed.length) return listed;
  return [line(result.Message) || "validation failed without a message"];
}

/** `before` and `after` are { result, extra }: the output of the validator and of extra-checks.mjs. */
export function validationVerdict(kind, project, before, after) {
  const errorsOf = (v) => {
    const errors = validationErrors(v.result);
    return errors && [...errors, ...(v.extra ?? [])];
  };
  const name = `${project === "." ? "the project" : project} (${kind})`;
  const now = errorsOf(after);
  if (!now) return { ok: false, text: `${name}: the validation gave no readable result.` };
  const old = errorsOf(before) ?? [];
  const left = [...old];
  const added = now.filter((e) => {
    const i = left.indexOf(e);
    if (i >= 0) left.splice(i, 1);
    return i < 0;
  });
  const list = (errors) => errors.slice(0, 30).map((e) => `- ${e}`);
  if (added.length) return { ok: false, text: [`${name}: the fix adds validation errors.`, ...list(added)].join("\n") };
  const text = [`${name}: validation found no ${now.length ? "new " : ""}errors. It checks the structure, not what the project does.`];
  if (now.length) text.push("These errors were there before the fix:", ...list(now));
  return { ok: true, text: text.join("\n") };
}

if (process.argv[1]?.endsWith("studio-verdict.mjs")) {
  const [, , kind, project, ...rest] = process.argv;
  const load = (prefix) => ({ result: read(`${prefix}.json`), extra: read(`${prefix}-extra.json`) });
  const v = kind === "rpa" ? buildVerdict(project, Number(rest[0]), read(rest[1]), Number(rest[2]), read(rest[3]), rest[4] ? read(rest[4]) : null) : validationVerdict(kind, project, load(rest[0]), load(rest[1]));
  console.log(v.text);
  process.exit(v.ok ? 0 : 1);
}
