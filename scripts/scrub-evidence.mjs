#!/usr/bin/env node
// Remove personal data from the captured evidence, in place.
//   usage: scrub-evidence.mjs <raw dir>
//
// Runs at the end of gather-evidence.sh, before Claude or an uploaded artifact sees the captures.
// Orchestrator's own log exclusions do not cover the job record: it holds the
// job's input and output arguments as they were.
//
// - Argument and payload fields keep their key names and lose every value.
// - A field whose name says personal or secret loses its value.
// - Every other text loses what looks like a credential, an e-mail address, a card number, ...
//
// Fails closed: a file that cannot be parsed cannot be redacted, so its content is dropped.
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { redact } from "./lib/scrub.mjs";

const REDACTED = "[REDACTED]";

/** Job arguments and queue transaction data: an unknown key name is no reason to keep a value. */
const PAYLOAD_FIELDS = new Set(["inputarguments", "outputarguments", "inputs", "outputs", "specificcontent", "output", "analytics"]);

// Long fragments are matched anywhere in a key; short ones only as a whole word, because
// "sin" is in "ProcesSINg" and "tax" is in "synTAX". ProcessingExceptionType must survive.
const SENSITIVE_PART =
  /password|passwd|secret|credential|apikey|api_key|accesstoken|refreshtoken|privatekey|firstname|lastname|surname|fullname|givenname|maidenname|dateofbirth|birthdate|birthday|email|phone|mobile|postcode|postalcode|sortcode|iban|swift|cvv|cvc|applicant|customer|salary|income|address|nationalid|passport|driverlicen[cs]e|taxid|ssn/i;
const SENSITIVE_WORD = new Set(["ssn", "sin", "nino", "dob", "tax", "vat", "nif", "pan", "zip", "card", "account", "routing", "pin", "pass", "pwd", "token", "auth", "otp"]);
const words = (key) => key.split(/[^A-Za-z0-9]+|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/);

export const isSensitiveKey = (key) => SENSITIVE_PART.test(key) || words(key).some((w) => SENSITIVE_WORD.has(w.toLowerCase()));

/** Keep the structure and the key names, drop the values. Null and booleans carry nothing personal. */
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
  return redact(text);
}

/** A card number that is stored as a number. The check digit keeps most ids and timestamps. */
function isCard(n) {
  const digits = String(n);
  if (!/^[2-6]\d{14,15}$/.test(digits)) return false;
  const sum = [...digits].reverse().reduce((s, d, i) => s + (i % 2 ? [0, 2, 4, 6, 8, 1, 3, 5, 7, 9][d] : Number(d)), 0);
  return sum % 10 === 0;
}

export function scrub(node) {
  if (typeof node === "string") return scrubText(node);
  if (typeof node === "number" && isCard(node)) return "[CARD]";
  if (Array.isArray(node)) return node.map(scrub);
  if (!node || typeof node !== "object") return node;
  return Object.fromEntries(
    Object.entries(node).map(([key, value]) => {
      if (PAYLOAD_FIELDS.has(key.toLowerCase())) return [key, blankPayload(value)];
      if (value !== null && isSensitiveKey(key)) return [key, REDACTED];
      return [key, scrub(value)];
    }),
  );
}

function main(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (name.endsWith(".stderr")) {
      writeFileSync(path, redact(readFileSync(path, "utf8")));
      continue;
    }
    if (!name.endsWith(".json")) continue;
    let data;
    try {
      data = JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, ""));
    } catch {
      rmSync(path);
      writeFileSync(`${path.slice(0, -5)}.stderr`, "The capture was not valid JSON, so it could not be redacted and was dropped.\n");
      console.log(`::warning::${name} was not valid JSON and was dropped`);
      continue;
    }
    writeFileSync(path, `${JSON.stringify(scrub(data), null, 2)}\n`);
  }
  console.log("evidence redacted");
}

if (process.argv[1]?.endsWith("scrub-evidence.mjs")) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("usage: scrub-evidence.mjs <raw dir>");
    process.exit(2);
  }
  main(dir);
}
