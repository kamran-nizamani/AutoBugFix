import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createRequire } from "node:module";
import { once } from "node:events";

let server;
let url;
let mockAIText;
let mockAICalls = 0;
before(async () => {
  process.env.VERCEL = "1";
  process.env.MONGODB_URI = "";
  process.env.AI_API_KEY = "";
  process.env.GEMINI_API_KEY = "";
  const require = createRequire(import.meta.url);
  // Replace only the provider export in this test process. The bundled
  // Express app and its JSON parsing are real; no provider SDK call can occur.
  const sdkPath = require.resolve("@google/genai");
  const sdk = require(sdkPath);
  const original = require.cache[sdkPath].exports;
  require.cache[sdkPath].exports = { ...sdk, GoogleGenAI: class {
    models = { generateContent: async () => { mockAICalls++; return { text: mockAIText }; } };
  } };
  let app;
  try { app = require("../dist/server.cjs").default; }
  finally { require.cache[sdkPath].exports = original; }
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  url = `http://127.0.0.1:${server.address().port}/api/analyze/static`;
});
after(async () => {
  if (server) await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
});

async function scan(body) {
  const response = await fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
}

test("reports JavaScript syntax positions instead of running invalid code", async () => {
  const { status, data } = await scan({ language: "javascript", code: "export const ok = 1;\nexport const bad = ;" });
  assert.equal(status, 200);
  assert.ok(data.diagnostics.some(d => d.kind === "syntax" && d.line === 2 && d.column > 0));
  assert.ok(data.diagnostics.every(d => d.kind === "syntax"));
});

test("reports unused variables and imports while not resolving external modules", async () => {
  const { status, data } = await scan({
    language: "typescript",
    code: "import { neverUsed } from './missing';\nexport function f(used: number) {\n  const unused = 1;\n  return used;\n}",
  });
  assert.equal(status, 200);
  assert.ok(data.diagnostics.some(d => d.kind === "unused" && d.line === 1 && d.message.includes("neverUsed")));
  assert.ok(data.diagnostics.some(d => d.kind === "unused" && d.line === 3 && d.message.includes("unused")));
  assert.ok(data.diagnostics.every(d => d.kind === "unused" && d.code !== 2792));
});

test("JavaScript unused locals are reported without an AI key", async () => {
  const { status, data } = await scan({ language: "javascript", code: "export function f() { const unused = 1; return 2; }" });
  assert.equal(status, 200);
  assert.equal(data.diagnostics[0].kind, "unused");
});

test("clean module has no supported diagnostics or fabricated metrics", async () => {
  const { status, data } = await scan({ language: "typescript", code: "export const plus = (x: number) => x + 1;" });
  assert.equal(status, 200);
  assert.deepEqual(data, { language: "typescript", diagnostics: [], truncated: false });
});

test("source is not executed", async () => {
  const { status, data } = await scan({ language: "javascript", code: "throw new Error('must not run');" });
  assert.equal(status, 200);
  assert.deepEqual(data.diagnostics, []);
});

test("input validation rejects unsupported language, empty and oversized code", async () => {
  for (const body of [{ language: "python", code: "print(1)" }, { language: "javascript", code: " " }, { language: "typescript", code: 1 }]) {
    assert.equal((await scan(body)).status, 400);
  }
  assert.equal((await scan({ language: "typescript", code: "a".repeat(20001) })).status, 413);
});

test("limits result count and declares truncation", async () => {
  const code = Array.from({ length: 110 }, (_, i) => `const value${i} = 1;`).join("\n");
  const { status, data } = await scan({ language: "typescript", code });
  assert.equal(status, 200);
  assert.equal(data.diagnostics.length, 100);
  assert.equal(data.truncated, true);
});

test("reports unreachable statements after unconditional return or throw in JS and TS", async () => {
  for (const [language, code] of [
    ["typescript", "export function f(): number {\n  return 1;\n  console.log('never');\n}"],
    ["javascript", "export function f() {\n  throw new Error('not executed');\n  console.log('never');\n}"],
  ]) {
    const { status, data } = await scan({ language, code });
    assert.equal(status, 200);
    assert.ok(data.diagnostics.some(d => d.kind === "unreachable" && d.code === 7027 && d.line === 3 && d.column === 3));
  }
});

test("does not mistake conditional control flow for unreachable code", async () => {
  const { status, data } = await scan({
    language: "typescript",
    code: "export function f(flag: boolean): number {\n  if (flag) return 1;\n  return 2;\n}",
  });
  assert.equal(status, 200);
  assert.deepEqual(data.diagnostics, []);
});

test("syntax errors take precedence over unreachable diagnostics", async () => {
  const { status, data } = await scan({
    language: "javascript",
    code: "export function f() { return 1; console.log('never'); }\nexport const broken = ;",
  });
  assert.equal(status, 200);
  assert.ok(data.diagnostics.length > 0);
  assert.ok(data.diagnostics.every(d => d.kind === "syntax"));
});

test("reports repeated literal object keys at the later property in both JS and TS", async () => {
  for (const language of ["javascript", "typescript"]) {
    const { status, data } = await scan({
      language, code: 'export const config = { timeout: 100,\n  timeout: 1, a: 1,\n  "a": 2 };',
    });
    assert.equal(status, 200);
    assert.deepEqual(data.diagnostics.map(({ kind, code, line, column }) => ({ kind, code, line, column })), [
      { kind: "duplicate-property", code: 1117, line: 2, column: 3 },
      { kind: "duplicate-property", code: 1117, line: 3, column: 3 },
    ]);
  }
});

test("separate objects, accessor pairs and dynamic overrides are not duplicate literal properties", async () => {
  for (const language of ["javascript", "typescript"]) {
    const { status, data } = await scan({
      language,
      code: "export const a = { x: 1 };\nexport const b = { x: 2 };\nexport const accessors = { get x() { return 1; }, set x(value) { console.log(value); } };\nexport const c = { ...a, x: 3 };\nexport function dynamic(key) { return { x: 1, [key]: 2 }; }",
    });
    assert.equal(status, 200);
    assert.deepEqual(data.diagnostics, []);
  }
});

test("syntax errors take precedence over duplicate-property diagnostics", async () => {
  const { status, data } = await scan({
    language: "javascript",
    code: "export const config = { x: 1, x: 2 };\nexport const broken = ;",
  });
  assert.equal(status, 200);
  assert.ok(data.diagnostics.length > 0);
  assert.ok(data.diagnostics.every(d => d.kind === "syntax"));
});

test("reports compiler grammar errors for invalid control-flow placement", async () => {
  const cases = [
    ["return 1;", 1108, 1],
    ["break;", 1105, 1],
    ["continue;", 1104, 1],
    ["export function f() {\n  await 1;\n}", 1308, 2],
    ["export function f() {\n  yield 1;\n}", 1163, 2],
    ["export function f() { break missing; }", 1107, 1],
    ["label: { continue label; }", 1115, 1],
  ];
  for (const language of ["javascript", "typescript"]) {
    for (const [code, expected, line] of cases) {
      const { status, data } = await scan({ language, code });
      assert.equal(status, 200);
      assert.ok(data.diagnostics.some(d => d.kind === "syntax" && d.code === expected && d.line === line && d.column > 0),
        `${language}: ${code} => ${JSON.stringify(data)}`);
      assert.ok(data.diagnostics.every(d => d.kind === "syntax"));
    }
  }
});

test("accepts valid control flow including top-level module await and generator yield", async () => {
  for (const language of ["javascript", "typescript"]) {
    const { status, data } = await scan({
      language,
      code: "export async function f() { await 1; return 2; }\nexport function* g() { yield 1; }\nouter: for (;;) { if (Math.random()) continue outer; break outer; }\nswitch (1) { case 1: break; }\nawait 1;",
    });
    assert.equal(status, 200);
    assert.deepEqual(data.diagnostics, []);
  }
});

test("control-flow grammar errors take precedence over unused findings", async () => {
  const { status, data } = await scan({
    language: "typescript",
    code: "const unused = 1;\nreturn 2;",
  });
  assert.equal(status, 200);
  assert.ok(data.diagnostics.some(d => d.kind === "syntax" && d.code === 1108));
  assert.ok(data.diagnostics.every(d => d.kind === "syntax"));
});


test("AI analyzer rejects malformed provider JSON instead of returning a successful audit", async () => {
  assert.equal(mockAICalls, 0, "static scans must not call the mock provider");
  const valid = {
    hasBugs: true, severity: "high", bugType: "Fixture", summary: "Synthetic finding",
    explanation: "Synthetic explanation", suggestedFix: "export const ok = 1;",
    vulnerabilities: [{ line: 1, issue: "Fixture issue", suggestion: "Fixture suggestion" }],
    metrics: { securityScore: 0, performanceRating: 100, readabilityScore: 52.5, complexityScore: 70 },
  };
  const cases = [
    null, {}, { ...valid, hasBugs: "false" }, { ...valid, hasBugs: false }, { ...valid, severity: "urgent" },
    { ...valid, summary: { text: "bad" } }, { ...valid, suggestedFix: null },
    { ...valid, vulnerabilities: null }, { ...valid, vulnerabilities: [{ ...valid.vulnerabilities[0], line: 0 }] },
    { ...valid, vulnerabilities: [{ ...valid.vulnerabilities[0], suggestion: 42 }] },
    { ...valid, metrics: null }, { ...valid, metrics: { ...valid.metrics, securityScore: 101 } },
    { ...valid, metrics: { ...valid.metrics, complexityScore: "75" } },
  ];
  process.env.AI_API_KEY = "offline-fixture-not-a-real-key";
  async function request(payload) {
    mockAIText = JSON.stringify(payload);
    const response = await fetch(url.replace(/\/static$/, ""), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ language: "javascript", code: "export const ok = 1;" }),
    });
    return { status: response.status, data: await response.json() };
  }
  for (const payload of cases) {
    const { status, data } = await request(payload);
    assert.equal(status, 502, JSON.stringify(payload));
    assert.match(data.detail, /Invalid AI diagnostics response/);
  }
  for (const payload of [valid, { ...valid, hasBugs: false, severity: "low", bugType: "", vulnerabilities: [], suggestedFix: "" }]) {
    assert.deepEqual(await request(payload), { status: 200, data: payload });
  }
  assert.equal(mockAICalls, cases.length + 2);
});

test("AI finding locations must refer to lines in the submitted source", async () => {
  const fixture = {
    hasBugs: true, severity: "medium", bugType: "Fixture", summary: "Synthetic finding",
    explanation: "Synthetic explanation", suggestedFix: "export const ok = 1;",
    vulnerabilities: [], metrics: { securityScore: 50, performanceRating: 50, readabilityScore: 50, complexityScore: 50 },
  };
  process.env.AI_API_KEY = "offline-fixture-not-a-real-key";
  const outcomes = [];
  for (const [code, lines] of [["const x = 1;", 1], ["const x = 1;\n", 2], ["const x = 1;\r\nconst y = 2;", 2],
    ["const x = 1;\rconst y = 2;", 2], ["const x = 1;\u2028const y = 2;\u2029const z = 3;", 3]]) {
    for (const line of [lines, lines + 1]) {
      mockAIText = JSON.stringify({ ...fixture, vulnerabilities: [{ line, issue: "Fixture issue", suggestion: "Fixture suggestion" }] });
      const response = await fetch(url.replace(/\/static$/, ""), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ language: "javascript", code }),
      });
      const data = await response.json();
      outcomes.push({ status: response.status, line, lines });
      if (response.status === 502) assert.match(data.detail, /Invalid AI diagnostics response/);
    }
  }
  assert.deepEqual(outcomes.map(x => x.status), [200,502,200,502,200,502,200,502,200,502], JSON.stringify(outcomes));
});

test("reports uninitialized and repeated binding declarations in virtual modules", async () => {
  const cases = [
    ["export const missing;", 1155, [1]],
    ["export function f() {\n  const missing;\n  return missing;\n}", 1155, [2]],
    ["export let [a, b];", 1182, [1]],
    ["export const x = 1;\nexport const x = 2;", 2451, [1, 2]],
    ["export function f() {\n  let x = 1;\n  let x = 2;\n  return x;\n}", 2451, [2, 3]],
  ];
  const failures = [];
  for (const language of ["javascript", "typescript"]) {
    for (const [code, expected, lines] of cases) {
      const { status, data } = await scan({ language, code });
      assert.equal(status, 200);
      const matches = data.diagnostics.filter(d => d.kind === "syntax" && d.code === expected);
      if (JSON.stringify(matches.map(d => d.line)) !== JSON.stringify(lines) ||
          !matches.every(d => d.column > 0) || !data.diagnostics.every(d => d.kind === "syntax")) {
        failures.push({ language, code, expected, lines, actual: data.diagnostics });
      }
    }
  }
  assert.deepEqual(failures, []);
});

test("legal shadowing, repeated var, loop declarations and TypeScript declaration merging remain supported", async () => {
  const common = "export function f(items) { let x = 1; { let x = 2; console.log(x); } for (const item of items) console.log(item); for (const key in items) console.log(key); return x; }\nexport var count = 1; export var count = 2;";
  for (const language of ["javascript", "typescript"]) {
    const { status, data } = await scan({ language, code: common });
    assert.equal(status, 200);
    assert.deepEqual(data.diagnostics, []);
  }
  const result = await scan({ language: "typescript", code: "export declare const value: number;\nexport interface Item { x: number } export interface Item { y: number }\nexport function f(x: number): number; export function f(x: number) { return x; }" });
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.diagnostics, []);
});

test("binding grammar errors take precedence over unused diagnostics", async () => {
  const { status, data } = await scan({ language: "typescript", code: "const unused = 1;\nexport const missing;" });
  assert.equal(status, 200);
  assert.ok(data.diagnostics.some(d => d.kind === "syntax" && d.code === 1155));
  assert.ok(data.diagnostics.every(d => d.kind === "syntax"));
});

test("reports duplicate default exports, constructor implementations and reserved private constructor names", async () => {
  // The Node parser rejects the JavaScript equivalents without executing them.
  const { spawnSync } = await import("node:child_process");
  const cases = [
    ["export default 1;\nexport default 2;", 2528, [1, 2]],
    ["export class C {\n  constructor() {}\n  constructor() {}\n}", 2392, [2, 3]],
    ["export class C {\n  #constructor;\n}", 18012, [2]],
  ];
  const failures = [];
  for (const [code, expected, lines] of cases) {
    const check = spawnSync(process.execPath, ["--input-type=module", "--check"], { input: code, encoding: "utf8" });
    assert.equal(check.status, 1, check.stderr);
    assert.match(check.stderr, /SyntaxError/);
    for (const language of ["javascript", "typescript"]) {
      const { status, data } = await scan({ language, code });
      assert.equal(status, 200);
      const matches = data.diagnostics.filter(d => d.kind === "syntax" && d.code === expected);
      if (JSON.stringify(matches.map(d => d.line)) !== JSON.stringify(lines) ||
          !matches.every(d => d.column > 0) || !data.diagnostics.every(d => d.kind === "syntax")) {
        failures.push({ language, code, expected, lines, actual: data.diagnostics });
      }
    }
  }
  assert.deepEqual(failures, []);
});

test("single default exports, separate constructors and TypeScript constructor overloads remain valid", async () => {
  const common = "export default class C { #constructorName = 1; constructor() {} read() { return this.#constructorName; } }\nexport class D { constructor() {} }";
  for (const language of ["javascript", "typescript"]) {
    const { status, data } = await scan({ language, code: common });
    assert.equal(status, 200);
    assert.deepEqual(data.diagnostics, []);
  }
  const code = "export class C { constructor(value: string); constructor(value: number); constructor(value: string | number) { console.log(value); } }";
  const { status, data } = await scan({ language: "typescript", code });
  assert.equal(status, 200);
  assert.deepEqual(data.diagnostics, []);
});
