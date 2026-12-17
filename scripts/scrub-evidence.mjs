#!/usr/bin/env node
// Remove the values of arguments from the captured evidence, in place.
//   usage: scrub-evidence.mjs <raw dir>
//
// Runs at the end of gather-evidence.sh, before Claude or an uploaded artifact sees the captures.
// Job arguments, queue items and the inputs and outputs in a trace hold the data of the business
// process, and a fix does not need it. The names of the arguments stay.
//
// Logs and error texts stay as they are. A robot must not log personal data, keys or passwords:
// hiding them here would hide a mistake that belongs fixed in the automation.
//
// Fails closed: a file that cannot be parsed cannot be judged, so its content is dropped.
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const REDACTED = "[REDACTED]";

/** InputArguments, outputs, hitlTaskInputs, input.value, ... and the data of a queue item: SpecificContent, OutputData, ... */
const isPayload = (key) => /(input|output|argument)s?([._]?(data|value))?$|^specific(content|data)$|^analytics(data)?$/i.test(key);

/** Keep the structure and the key names, drop the values. Null and booleans say nothing about a person. */
function blank(node) {
  if (Array.isArray(node)) return node.map(blank);
  if (node && typeof node === "object") return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, blank(v)]));
  return node === null || typeof node === "boolean" ? node : REDACTED;
}

/** Orchestrator returns arguments as a JSON string, which would hide the keys inside it. */
function blankPayload(value) {
  if (typeof value !== "string") return blank(value);
  if (!value.trim()) return value;
  try {
    return JSON.stringify(blank(JSON.parse(value)));
  } catch {
    return REDACTED;
  }
}

/** A text that is itself JSON, such as a trace span's Attributes, hides its keys: look inside. */
function scrubText(text) {
  if (/^\s*[{[]/.test(text)) {
    try {
      return JSON.stringify(scrub(JSON.parse(text)));
    } catch {
      /* not JSON after all */
    }
  }
  return text;
}

export function scrub(node) {
  if (typeof node === "string") return scrubText(node);
  if (Array.isArray(node)) return node.map(scrub);
  if (!node || typeof node !== "object") return node;
  return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, isPayload(key) ? blankPayload(value) : scrub(value)]));
}

function main(dir) {
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
    const path = join(dir, name);
    let data;
    try {
      data = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
    } catch {
      rmSync(path);
      writeFileSync(`${path.slice(0, -5)}.stderr`, "The capture was not valid JSON, so its arguments could not be removed and it was dropped.\n");
      console.log(`::warning::${name} was not valid JSON and was dropped`);
      continue;
    }
    writeFileSync(path, `${JSON.stringify(scrub(data), null, 2)}\n`);
  }
  console.log("argument values removed");
}

if (process.argv[1]?.endsWith("scrub-evidence.mjs")) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("usage: scrub-evidence.mjs <raw dir>");
    process.exit(2);
  }
  main(dir);
}
