import { describe, expect, it } from "vitest";
import { canonicalInfo, faultSignature, normalizeInfo } from "../src/signature.js";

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
  // breaks, and so does the job's Info that the flow sends; an Orchestrator webhook, which an
  // older caller may send, has it as one JSON-escaped line with a different head and tail.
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

  // A one-line message has no real line break, but a Windows path in it holds "\r" and "\n".
  const B = "\\";
  const missing = (file: string) => `System.IO.DirectoryNotFoundException: Could not find a part of the path "C:${B}Users${B}robot${B}new${B}${file}".`;

  it("leaves a one-line message with a Windows path as it is", () => {
    expect(canonicalInfo(missing("a.xlsx"))).toBe(missing("a.xlsx"));
    expect(canonicalInfo(`Could not open C:${B}new${B}temp${B}out.txt`)).toBe(`Could not open C:${B}new${B}temp${B}out.txt`);
    expect(faultSignature("P", missing("a.xlsx"))).not.toBe(faultSignature("P", missing("b.xlsx")));
  });

  it("reads a webhook fault that was cut in the middle of an escape", () => {
    const escaped = webhookInfo(JOBS_GET_INFO);
    for (const cut of [`${escaped}${B}`, `${escaped}${B}u00`]) expect(faultSignature("AutofixDemo", cut), cut.slice(-6)).toBe(faultSignature("AutofixDemo", JOBS_GET_INFO));
  });

  it("keeps HTTP status codes apart", () => {
    const forms = [
      (code: number) => `HTTP ${code}`,
      (code: number) => `HTTP/1.1 ${code} from the server`,
      (code: number) => `Request failed with HTTP status code: ${code}`,
      (code: number) => `System.Net.Http.HttpRequestException: Response status code does not indicate success: ${code}.`,
      (code: number) => `System.Net.WebException: The remote server returned an error: (${code}).`,
      (code: number) => `StatusCode=${code}`,
    ];
    for (const form of forms) {
      expect(faultSignature("P", form(401)), form(401)).not.toBe(faultSignature("P", form(503)));
      expect(faultSignature("P", form(503)), form(503)).toBe(faultSignature("P", form(503)));
    }
  });

  it("still ignores other numbers next to HTTP", () => {
    const same = (a: string, b: string) => expect(faultSignature("P", a)).toBe(faultSignature("P", b));
    same("GET http://crm/api/orders/401 timed out", "GET http://crm/api/orders/503 timed out");
    same("HTTP 503 after 120 ms, request 88123", "HTTP 503 after 480 ms, request 90417");
    same("HTTP request 401 timed out", "HTTP request 402 timed out");
  });

  const differs = (a: string, b: string) => expect(faultSignature("P", a)).not.toBe(faultSignature("P", b));
  const same = (a: string, b: string) => expect(faultSignature("P", a)).toBe(faultSignature("P", b));

  it("tells two faults with the same message in coded workflows apart by the project's own code", () => {
    const info = (file: string, line: number) =>
      [
        "Object reference not set to an instance of an object.",
        "",
        "System.NullReferenceException: Object reference not set to an instance of an object.",
        "   at System.Linq.Enumerable.First[TSource](IEnumerable`1 source)",
        `   at Shop.${file}.Execute() in C:\\p\\1.0.${line}\\${file}.cs:line ${line}`,
        "   at UiPath.CodedWorkflows.Run()",
      ].join("\r\n");
    differs(info("Login", 40), info("Report", 12));
    same(info("Login", 40), info("Login", 57));
    same(webhookInfo(info("Login", 40)), info("Login", 40));
  });

  // The layout of real coded workflows, 2026-12: the robot runs them inside generated activities.
  it("looks at the code of a real coded workflow, which has activity lines too", () => {
    const error = "Object reference not set to an instance of an object.";
    const info = (file: string, fn: string, line = 12) =>
      `${error}\r\n\r\nin ${file}.cs\r\n    at ${file}ActivityChild "${file}"\r\n    at MainActivity "Main"\r\n\r\nSystem.NullReferenceException: ${error}\r\n   at CallSite.Target(Closure , CallSite , Object )\r\n   at Shop.${fn}(String path) in C:\\w\\${file}.cs:line ${line}\r\n   at Shop.${file}ActivityChild.b__5() in C:\\w\\${file}Activity.cs:line 57`;
    differs(info("Main", "LoadConfig.Execute"), info("Main", "LoadData.Execute"));
    same(info("Main", "LoadConfig.Execute"), info("Main", "LoadConfig.Execute", 99));
    differs(info("Facturação", "A.Execute"), info("Facturação", "B.Execute"));
    same(webhookInfo(info("Main", "A.Execute")), info("Main", "A.Execute"));
  });

  it("does not take a library call in JavaScript for the place", () => {
    const info = (fn: string) => `TypeError: x is undefined\n    at JSON.parse (<anonymous>)\n    at get (/app/node_modules/a/b.js:1:1)\n    at ${fn} (/app/o.js:10:5)`;
    differs(info("load"), info("save"));
  });

  it("ignores a long id in the second line, but not a short code", () => {
    const info = (second: string) => `x\n\nSystem.Exception: x\n${second}\n   at Shop.Main.Execute()`;
    same(info("Trace ID: 0HN8ABCDEF"), info("Trace ID: 0HN9ABCDXY"));
    same(info("job 3f1c2a9e-1111-4a2b-8333-444455556666"), info("job 9a9a9a9a-1111-4c3d-8333-444455556667"));
    differs(info("Total is missing"), info("Date is missing"));
    differs(info("Field Address1Line"), info("Field CustomerVat2"));
  });

  it("keeps the activity when the message is long", () => {
    const info = (activity: string) => `x\n    at Throw "${activity}"\n\nSystem.Exception: ${"a".repeat(250)}\n${"b".repeat(300)}\n   at N.M()`;
    differs(info("Post the invoice"), info("Cancel the order"));
  });

  it("does the same for Python, where the innermost call comes last", () => {
    const info = (file: string, line: number, fn = "load") =>
      `Traceback (most recent call last):\n  File "/app/main.py", line 10, in main\n    run()\n  File "/app/v${line}/${file}", line ${line}, in ${fn}\n    return data["id"]\n  File "/usr/lib/python3.12/json/decoder.py", line 9, in decode\nKeyError: 'id'`;
    differs(info("orders.py", 22), info("suppliers.py", 22));
    differs(info("orders.py", 22), info("orders.py", 22, "save"));
    same(info("orders.py", 22), info("orders.py", 31));
  });

  it("counts the second line of a message, unless it is data", () => {
    const info = (message: string, activity = "Throw") => `${message}\r\n\r\nin Main.xaml\r\n    at Throw "${activity}"\r\n\r\nSystem.Exception: ${message}\r\n   at Namespace_m4jghhguw7.Main_Expressions.__Expr1Get()`;
    differs(info("Validation failed:\r\nTotal is missing"), info("Validation failed:\r\nDate is missing"));
    same(info('HTTP 500\r\n{"trace":"a8fZ"}'), info('HTTP 500\r\n{"trace":"k2Lq"}'));
    differs(info("x", 'Say "hi" to A'), info("x", 'Say "hi" to B'));
  });

  it("keeps a message without an exception whole, with or without a stack", () => {
    differs("Login failed\r\n   at Shop.Login.Execute()", "Mail failed\r\n   at Shop.Login.Execute()");
  });

  it("keeps a different failing activity a different fault", () => {
    const other = JOBS_GET_INFO.replace('at Assign "Normalize Customer Note"', 'at Assign "Parse Amount"');
    expect(faultSignature("AutofixDemo", other)).not.toBe(faultSignature("AutofixDemo", JOBS_GET_INFO));
  });
});
