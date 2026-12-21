#!/usr/bin/env node
// What UiPath's validators do not look at, checked here.
//   usage: extra-checks.mjs <kind> <agent or flow folder | project file>      stdout: a JSON array of problems
//
// - agent: the two copies an agent keeps of each prompt, `content` and the same text cut into
//   `contentTokens`, must match. A fix that changes only one looks right and may change nothing.
//   `uip agent validate` sees that too, but only for an agent of the current version. An older
//   one has to be refreshed first, and the refresh silently rebuilds the tokens.
// - api, bpmn, case: scripts and expressions must parse as JavaScript. `uip api-workflow
//   validate` accepts a script with a syntax error. Nothing is run, only parsed.
// - flow: `=js:` expressions must parse. `uip maestro flow validate` fails on a script node that
//   does not parse, but only warns about an expression in a field, with --strict-expressions
//   too. That option turns type findings into errors, and a flow that works can have some.
import { readdirSync, readFileSync } from "node:fs";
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
function textProblem(value, where, templates) {
  const m = /^\s*=js:([\s\S]+)$/.exec(value) ?? (templates ? /^\s*\$\{([\s\S]+)\}\s*$/.exec(value) : null);
  const error = m && syntaxError(m[1], true);
  return error ? [`${where}: expression has a JavaScript syntax error: ${error}`] : [];
}

/**
 * Where a value sits. An item of a list is named by its `id` when it has one: a fix that adds a
 * node then does not move the others, and an error that was there before keeps its text.
 */
const step = (list, k, v) => (Array.isArray(list) && typeof v?.id === "string" && v.id ? `[${v.id}]` : `/${k}`);

/**
 * `flow`: only `=js:` expressions, since the validator parses script nodes itself. The flow's
 * `definitions` are the node types it uses, copied in, with placeholders such as `{nodeId}`.
 */
export function scriptProblems(node, where = "", flow = false) {
  if (typeof node === "string") return textProblem(node, where || "/", !flow);
  if (!node || typeof node !== "object") return [];
  const own = [];
  if (!flow && !Array.isArray(node) && typeof node.code === "string" && /^(js|javascript)$/i.test(node.language ?? "")) {
    const error = syntaxError(node.code, false);
    if (error) own.push(`${where}/code: script has a JavaScript syntax error: ${error}`);
  }
  const definitions = (k) => flow && where === "" && k === "definitions";
  return [...own, ...Object.entries(node).flatMap(([k, v]) => (definitions(k) ? [] : scriptProblems(v, where + step(node, k, v), flow)))];
}

/** In BPMN the expressions sit in attributes and in element text. */
export const xmlScriptProblems = (xml) =>
  [...xml.matchAll(/"(\s*=js:[^"]+)"|>(\s*=js:[^<]+)</g)].flatMap((m) => {
    const value = unescapeXml(m[1] ?? m[2]);
    return textProblem(value, value.trim().slice(0, 60));
  });

const agentCheck = { file: "agent.json", problems: (text) => tokenProblems(JSON.parse(text)) };
const jsonScripts = { problems: (text) => scriptProblems(JSON.parse(text)) };
/** A flow is checked as a folder: each .flow file in it. */
const flowCheck = { files: (dir) => readdirSync(dir).filter((f) => f.endsWith(".flow")).sort(), problems: (text) => scriptProblems(JSON.parse(text), "", true) };
/** Python has no entry: ruff covers it. */
const CHECKS = { agent: agentCheck, "inline-agent": agentCheck, api: jsonScripts, case: jsonScripts, bpmn: { problems: xmlScriptProblems }, flow: flowCheck };

const readText = (file) => readFileSync(file, "utf8").replace(/^\uFEFF/, "");

export function extraChecks(kind, path) {
  const check = CHECKS[kind];
  if (!check) return [];
  if (check.files) {
    let files;
    try {
      files = check.files(path);
    } catch {
      return ["the project folder cannot be read"];
    }
    return files.flatMap((f) => {
      try {
        return check.problems(readText(join(path, f))).map((p) => `${f}: ${p}`);
      } catch {
        return [`${f} cannot be read`];
      }
    });
  }
  try {
    return check.problems(readText(check.file ? join(path, check.file) : path));
  } catch {
    return [`${check.file ?? "the project file"} cannot be read`];
  }
}

if (process.argv[1]?.endsWith("extra-checks.mjs")) console.log(JSON.stringify(extraChecks(process.argv[2], process.argv[3])));
