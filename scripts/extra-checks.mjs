#!/usr/bin/env node
// What UiPath's validators do not look at, checked here.
//   usage: extra-checks.mjs <kind> <agent folder | project file>      stdout: a JSON array of problems
//
// - agent: the two copies an agent keeps of each prompt, `content` and the same text cut into
//   `contentTokens`, must match. A fix that changes only one looks right and may change nothing.
//   `uip agent validate` sees that too, but only for an agent of the current version. An older
//   one has to be refreshed first, and the refresh silently rebuilds the tokens.
// - api, bpmn, case: scripts and expressions must parse as JavaScript. `uip api-workflow
//   validate` accepts a script with a syntax error. Nothing is run, only parsed.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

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

/** The syntax error in a piece of JavaScript, or null. `new vm.Script` compiles and never runs it. */
function syntaxError(code, isExpression) {
  try {
    new vm.Script(isExpression ? `(async () => (${code}\n))` : `(async function () {${code}\n})`);
    return null;
  } catch (e) {
    return e.message;
  }
}

const ENTITIES = { quot: '"', apos: "'", amp: "&", lt: "<", gt: ">" };
const unescapeXml = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|quot|apos|amp|lt|gt);/gi, (_, e) =>
    e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e.toLowerCase()],
  );

/** Problems in one text value: `=js:<expression>` anywhere, `${ <expression> }` in API workflows. */
function textProblem(value, where) {
  const m = /^\s*=js:([\s\S]+)$/.exec(value) ?? /^\s*\$\{([\s\S]+)\}\s*$/.exec(value);
  const error = m && syntaxError(m[1], true);
  return error ? [`${where}: expression has a JavaScript syntax error: ${error}`] : [];
}

export function scriptProblems(node, where = "") {
  if (typeof node === "string") return textProblem(node, where || "/");
  if (!node || typeof node !== "object") return [];
  const own = [];
  if (!Array.isArray(node) && typeof node.code === "string" && /^(js|javascript)$/i.test(node.language ?? "")) {
    const error = syntaxError(node.code, false);
    if (error) own.push(`${where}/code: script has a JavaScript syntax error: ${error}`);
  }
  return [...own, ...Object.entries(node).flatMap(([k, v]) => scriptProblems(v, `${where}/${k}`))];
}

/** In BPMN the expressions sit in attributes and in element text. */
export const xmlScriptProblems = (xml) =>
  [...xml.matchAll(/"(\s*=js:[^"]+)"|>(\s*=js:[^<]+)</g)].flatMap((m) => {
    const value = unescapeXml(m[1] ?? m[2]);
    return textProblem(value, value.trim().slice(0, 60));
  });

const agentCheck = { file: "agent.json", problems: (text) => tokenProblems(JSON.parse(text)) };
const jsonScripts = { problems: (text) => scriptProblems(JSON.parse(text)) };
/** Kinds without an entry (flow, python) have nothing to add: their validators cover it. */
const CHECKS = { agent: agentCheck, "inline-agent": agentCheck, api: jsonScripts, case: jsonScripts, bpmn: { problems: xmlScriptProblems } };

export function extraChecks(kind, path) {
  const check = CHECKS[kind];
  if (!check) return [];
  try {
    return check.problems(readFileSync(check.file ? join(path, check.file) : path, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return [`${check.file ?? "the project file"} cannot be read`];
  }
}

if (process.argv[1]?.endsWith("extra-checks.mjs")) console.log(JSON.stringify(extraChecks(process.argv[2], process.argv[3])));
