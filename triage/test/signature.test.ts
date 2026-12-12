import { describe, expect, it } from "vitest";
import { faultSignature, normalizeInfo } from "../src/signature.js";

describe("fault signature", () => {
  it("ignores volatile tokens (ids, numbers, timestamps)", () => {
    const a = faultSignature("P", "Timeout after 30000 ms for job 3f1c2a9e-1111-4222-8333-444455556666 at 2026-11-21T10:00:00Z");
    const b = faultSignature("P", "Timeout after 45000 ms for job 9a9a9a9a-1111-4222-8333-444455556666 at 2026-11-22T11:30:00.123Z");
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{12}$/);
  });

  it("separates processes", () => {
    expect(faultSignature("A", "boom")).not.toBe(faultSignature("B", "boom"));
  });

  // The shape of a real fault (staging, 2026-11-23). `jobs get` returns it with CRLF line
  // breaks; an Orchestrator webhook, which is where the flow gets the text from, sends it as
  // one JSON-escaped line with a different head and tail.
  const JOBS_GET_INFO = [
    "Object reference not set to an instance of an object.",
    "",
    "in Main.xaml",
    '    at Assign "Normalize Customer Note"',
    '    at Sequence "Process Customer Note"',
    '    at Main "Main"',
    "",
    "System.NullReferenceException: Object reference not set to an instance of an object.",
    "   at Namespace_m4jghhguw7.Main_Expressions.__Expr1Get()",
    "   at System.Activities.ActivityInstance.ResolveArguments(ActivityExecutor executor)",
  ].join("\r\n");
  const webhookInfo = (info: string) => `Source: Normalize Customer Note ${JSON.stringify(info).slice(1, -1)}\\r\\n--- end of stack trace from robot DESKTOP-MC ---`;

  it("gives a webhook fault and its jobs get record the same signature", () => {
    expect(faultSignature("AutofixDemo", webhookInfo(JOBS_GET_INFO))).toBe(faultSignature("AutofixDemo", JOBS_GET_INFO));
    expect(normalizeInfo(JOBS_GET_INFO)).toBe(
      'system.nullreferenceexception: object reference not set to an instance of an object. at assign "normalize customer note" at sequence "process customer note" at main "main"',
    );
  });

  it("keeps a different failing activity a different fault", () => {
    const other = JOBS_GET_INFO.replace('at Assign "Normalize Customer Note"', 'at Assign "Parse Amount"');
    expect(faultSignature("AutofixDemo", other)).not.toBe(faultSignature("AutofixDemo", JOBS_GET_INFO));
  });
});
