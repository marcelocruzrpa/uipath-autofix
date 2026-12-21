import { createHash } from "node:crypto";

/**
 * The stable part of a UiPath fault text. The same fault arrives in two forms:
 * - the job's `Info` in Orchestrator, which is what the flow sends: real CRLF line breaks;
 * - the job.faulted webhook, which an older caller may send: one line, JSON-escaped a second
 *   time (a literal backslash-r backslash-n for each line break, backslash-quote for each
 *   quote), and with a different first and last segment.
 * Both carry the same exception line ("System.NullReferenceException: ..."), with the next line of
 * its message, and the same place: the workflow frames (`at Assign "Normalize Customer Note"`), or
 * in code the innermost function of the project. Those make the signature. A text with neither,
 * such as a plain message, is used whole.
 *
 * The FaultTriage flow tells faults apart by the same parts (script_compare). Change both together.
 */
export function canonicalInfo(info: string): string {
  const text = (!info.includes("\n") && webhookText(info)) || info;
  const lines = text.split(/\r?\n/);
  const first = lines.findIndex((l) => /^\s*[A-Za-z_][\w.`]*(Exception|Error)\b[^:]*:/.test(l));
  const activities = lines.filter((l) => /^\s*at [^\s"(][^"(]*".*"\s*$/.test(l));
  // The robot runs a coded workflow inside an activity of its own: at MainActivityChild "Main".
  const inCode = activities.length === 0 || activities.some((l) => /^\s*at \S+ActivityChild "/.test(l));
  const code = inCode ? codePlace(lines) : [];
  if (first < 0 && activities.length === 0) return text;
  if (first < 0) return [...code, ...(inCode ? lines.filter((l) => l.trim() !== "").slice(0, 1) : []), ...activities].join("\n");
  // "Validation failed:" says nothing without its next line. Data such as JSON, and a long id, differ each time.
  const next = lines
    .slice(first + 1)
    .filter((l) => l.trim() !== "")
    .slice(0, 1)
    .filter((l) => !/^\s*(at |File "|---|[{[<])/.test(l))
    .map((l) => l.replace(/\b[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi, "<id>").replace(/\b(?=[A-Za-z_]*\d[\d_]*[A-Za-z][A-Za-z_]*\d)\w{8,}\b/g, "<id>"));
  // That line comes last: a long one must not push the activities out of what is compared.
  return [...code, lines[first], ...activities, ...next].join("\n");
}

/**
 * The text of a fault in the webhook's escaped form, or null. A one-line message that holds a
 * Windows path ("C:\Users\robot\new") has the same backslash-r and backslash-n, so the text
 * counts as escaped only when it reads as a JSON string and then holds a stack frame. A caller
 * may cut a long text in the middle of an escape: that escape is dropped.
 */
function webhookText(text: string): string | null {
  if (!/\\n/.test(text)) return null;
  for (const candidate of [text, text.replace(/\\(u[0-9a-fA-F]{0,3})?$/, "")]) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(`"${candidate}"`);
    } catch {
      continue;
    }
    return typeof parsed === "string" && /^\s*(at \S|File ")/m.test(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Code has no activity names. The innermost function of the project's own code tells two faults
 * with the same message apart. The path and the line number are left out: they change with each
 * version. .NET and JavaScript list the innermost call first, Python last.
 */
function codePlace(lines: string[]): string[] {
  const calls = lines.filter((l) => /^\s*at [^\s"(][^"(]*\(/.test(l) && !/node_modules|node:|\(<anonymous>\)/.test(l));
  const own = calls.filter((l) => !/^\s*at (System|Microsoft|UiPath|Newtonsoft|CallSite)\./.test(l));
  // .NET knows the file of the project's own code, but not that of a library.
  const call = own.find((l) => / in .+:line \d+\s*$/.test(l)) ?? own[0] ?? calls[0];
  if (call !== undefined) return [call.slice(0, call.indexOf("(")).trim().replace(/\bNamespace_\w+/, "Namespace")];
  const python = lines.filter((l) => /^\s*File "[^"]+", line \d+/.test(l)).reverse();
  const frame = python.find((l) => !/site-packages|dist-packages|[\\/]lib[\\/]python|[\\/]python\d+[\\/]lib[\\/]|"</i.test(l)) ?? python[0];
  return frame === undefined ? [] : [frame.trim().replace(/^File ".*?([^"\\/]+)", line \d+/, "$1")];
}

/**
 * An HTTP status code after the words that announce one: "HTTP 401", "HTTP/1.1 503",
 * "status code: 401", "Response status code does not indicate success: 503", "returned an
 * error: (401)". A bare number, or one in a URL, is not a status code. Expects lower case.
 */
const HTTP_STATUS =
  /\b(http(?:\/\d(?:\.\d)?)?(?:[ :=(]+(?:error|status|response|code))*|status ?code(?: does not indicate success)?|returned an error)([ :=(]+)([1-5]\d\d)\b/g;
const DIGITS = "abcdefghij";

/**
 * Normalize a UiPath job `Info` / error message so that repeated occurrences of the
 * same fault produce the same text: the stable part only (canonicalInfo), with volatile
 * tokens (GUIDs, timestamps, numbers, hex) replaced with placeholders. HTTP status codes
 * stay apart, because "HTTP 401" and "HTTP 503" are different faults.
 */
export function normalizeInfo(info: string): string {
  return canonicalInfo(info)
    .toLowerCase()
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<guid>")
    .replace(/\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}:\d{2}(\.\d+)?z?/g, "<ts>")
    .replace(/\b0x[0-9a-f]+\b/g, "<hex>")
    // Spelled with letters, so that the next line does not take them for a number.
    .replace(HTTP_STATUS, (_, words: string, gap: string, code: string) => `${words}${gap}<http-${code.replace(/\d/g, (d) => DIGITS.charAt(Number(d)))}>`)
    .replace(/\d+/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);
}

/**
 * 12-hex-char fault signature: sha256(processKey + "\n" + normalizedInfo). It marks the
 * PR or issue, so the same fault is recognised when it comes back.
 */
export function faultSignature(processKey: string, info: string): string {
  return createHash("sha256")
    .update(`${processKey}\n${normalizeInfo(info)}`)
    .digest("hex")
    .slice(0, 12);
}
