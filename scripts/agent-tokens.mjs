#!/usr/bin/env node
// Compare the two copies an agent keeps of each prompt: `content`, and the same text cut into
// `contentTokens`. A fix that changes only one of them looks right and may change nothing.
//   usage: agent-tokens.mjs <agent folder>      stdout: a JSON array of problems
//
// `uip agent validate` checks this too, but only for an agent of the current version. An older
// one has to be refreshed first, and the refresh silently rebuilds the tokens.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const WRAP = { simpleText: (s) => s, variable: (s) => `{{${s}}}`, expression: (s) => `@{${s}}` };
/** Whitespace inside the braces is not significant: "{{ input.x }}" is the variable input.x. */
const normal = (s) => s.replace(/(\{\{|@\{)\s*([^{}]*?)\s*(\}\}?)/g, "$1$2$3");

export function tokenProblems(agent) {
  const messages = Array.isArray(agent?.messages) ? agent.messages : [];
  return messages.flatMap((m, i) => {
    if (typeof m?.content !== "string") return [];
    const tokens = Array.isArray(m.contentTokens) ? m.contentTokens : null;
    const text = tokens?.map((t) => WRAP[t?.type]?.(String(t.rawString ?? "")) ?? "").join("");
    return tokens && normal(text) === normal(m.content) ? [] : [`messages[${i}]: contentTokens does not match content`];
  });
}

if (process.argv[1]?.endsWith("agent-tokens.mjs")) {
  let problems;
  try {
    problems = tokenProblems(JSON.parse(readFileSync(join(process.argv[2], "agent.json"), "utf8").replace(/^﻿/, "")));
  } catch {
    problems = ["agent.json is not valid JSON"];
  }
  console.log(JSON.stringify(problems));
}
