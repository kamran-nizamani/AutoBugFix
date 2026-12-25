import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createRequire } from "node:module";
import { once } from "node:events";

let server;
let url;
before(async () => {
  process.env.VERCEL = "1";
  process.env.MONGODB_URI = "";
  process.env.AI_API_KEY = "";
  process.env.GEMINI_API_KEY = "";
  const require = createRequire(import.meta.url);
  const app = require("../dist/server.cjs").default;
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
