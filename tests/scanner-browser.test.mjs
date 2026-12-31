import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createRequire } from "node:module";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

let server, browser, base;
before(async () => {
  process.env.VERCEL = "1";
  process.env.MONGODB_URI = "";
  process.env.AI_API_KEY = "";
  process.env.GEMINI_API_KEY = "";
  const require = createRequire(import.meta.url);
  const app = require("../dist/server.cjs").default;
  app.use(require("express").static(fileURLToPath(new URL("../dist", import.meta.url))));
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
});
after(async () => {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
});

async function openScanner(page) {
  await page.route("**/*", route => {
    const url = route.request().url();
    return url.startsWith(base + "/") && !url.endsWith("/api/analyze")
      ? route.continue() : route.abort();
  });
  await page.goto(base);
  await page.getByRole("button", { name: "Run AI scan" }).click();
}
const staticButton = page => page.locator("#trigger-static-analysis-btn");
const codeInput = page => page.locator("#code-input");
const diagnostics = page => page.getByText("Static Diagnostics", { exact: true });
const empty = page => page.getByText("No supported diagnostics found.", { exact: false });

test("completed diagnostics follow the exact editor contents and language", { timeout: 30000 }, async () => {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  try {
    await openScanner(page);
    await codeInput(page).fill("export const bad = ;");
    await staticButton(page).click();
    await diagnostics(page).waitFor();
    assert.equal(await page.getByText(/Line 1, column/).count(), 1);
    await codeInput(page).fill("export const good = 1;");
    await diagnostics(page).waitFor({ state: "hidden" });
    await staticButton(page).click();
    await empty(page).waitFor();
    await page.locator("#language-selector").selectOption("typescript");
    await diagnostics(page).waitFor({ state: "hidden" });
    await staticButton(page).click();
    await page.getByText("TypeScript: 0 findings.", { exact: false }).waitFor();
    await page.locator("#clear-code-btn").click();
    await diagnostics(page).waitFor({ state: "hidden" });
    assert.equal(await staticButton(page).isDisabled(), true);
  } finally {
    await page.close();
  }
});

test("late responses and errors cannot replace a newer scan or its loading state", { timeout: 30000 }, async () => {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  try {
    // Simulate a transport that completes despite cancellation, to exercise
    // the request-identity guard independently of AbortController.
    await page.addInitScript(() => {
      const original = window.fetch;
      window.completedStaticRequests = [];
      window.fetch = async (url, options) => {
        if (url !== "/api/analyze/static") return original(url, options);
        const { signal, ...rest } = options;
        const response = await original(url, rest);
        const text = response.text.bind(response);
        response.text = async () => {
          const value = await text();
          window.completedStaticRequests.push(JSON.parse(rest.body).code);
          return value;
        };
        return response;
      };
    });
    await openScanner(page);
    for (const status of [200, 500]) {
      const oldCode = `export const old${status} = ;`;
      const newCode = `export const good${status} = 1;`;
      let releaseOld, oldSeen, releaseNew, newSeen;
      const oldGate = new Promise(resolve => { releaseOld = resolve; });
      const newGate = new Promise(resolve => { releaseNew = resolve; });
      const sawOld = new Promise(resolve => { oldSeen = resolve; });
      const sawNew = new Promise(resolve => { newSeen = resolve; });
      const handler = async route => {
        const body = route.request().postDataJSON();
        if (body.code === oldCode) {
          oldSeen();
          await oldGate;
          await route.fulfill({ status, json: status === 200
            ? { language: "javascript", diagnostics: [{ code: 1109, kind: "syntax", line: 1, column: 1, message: "STALE FINDING" }], truncated: false }
            : { error: "STALE ERROR" } });
        } else {
          newSeen();
          await newGate;
          await route.continue();
        }
      };
      await page.route("**/api/analyze/static", handler);
      try {
        await codeInput(page).fill(oldCode);
        await staticButton(page).click();
        await sawOld;
        await codeInput(page).fill(newCode);
        await staticButton(page).click();
        await sawNew;
        releaseOld();
        await page.waitForFunction(code => window.completedStaticRequests.includes(code), oldCode);
        assert.equal(await staticButton(page).isDisabled(), true);
        assert.equal(await page.getByText("STALE FINDING").count(), 0);
        assert.equal(await page.getByText("STALE ERROR").count(), 0);
        releaseNew();
        await empty(page).waitFor();
        assert.equal(await page.getByText("STALE FINDING").count(), 0);
        assert.equal(await page.getByText("STALE ERROR").count(), 0);
      } finally {
        releaseOld();
        releaseNew();
        await page.unroute("**/api/analyze/static", handler);
      }
    }
  } finally {
    await page.close();
  }
});

test("changing the profile clears an AI result and its ticket action", { timeout: 30000 }, async () => {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  try {
    await openScanner(page);
    // Explicitly synthetic result; no AI provider or ticket write.
    await page.route("**/api/analyze", route => route.fulfill({ json: {
      hasBugs: true, severity: "high", bugType: "Fixture", summary: "Synthetic scan result",
      vulnerabilities: [{ line: 1, issue: "Fixture issue", suggestion: "Fixture suggestion" }],
      explanation: "Synthetic explanation", suggestedFix: "export const safe = 1;",
      metrics: { securityScore: 50, performanceRating: 50, readabilityScore: 50, complexityScore: 50 },
    }}));
    await page.locator("#trigger-analysis-btn").click();
    const ticket = page.locator("#create-tracker-ticket-btn");
    await ticket.waitFor();
    await page.locator("#profile-security").click();
    await ticket.waitFor({ state: "hidden" });
    assert.equal(await page.getByText("Synthetic scan result").count(), 0);
  } finally {
    await page.close();
  }
});

test("duplicate object keys reach the editor diagnostics with source positions", { timeout: 30000 }, async () => {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  try {
    await openScanner(page);
    await codeInput(page).fill("export const config = { timeout: 100,\n  timeout: 1 };");
    await staticButton(page).click();
    await diagnostics(page).waitFor();
    const finding = page.getByText("Line 2, column 3 · duplicate-property · TS1117", { exact: true });
    await finding.waitFor({ timeout: 5000 });
    await codeInput(page).fill("export const config = { timeout: 100 };");
    await staticButton(page).click();
    await empty(page).waitFor();
  } finally {
    await page.close();
  }
});

test("misplaced return reaches static diagnostics and clears after correction", { timeout: 30000 }, async () => {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  try {
    await openScanner(page);
    await codeInput(page).fill("return 1;");
    await staticButton(page).click();
    await diagnostics(page).waitFor();
    await page.getByText(/Line 1, column \d+ · syntax · TS1108/).waitFor();
    await codeInput(page).fill("export function f() { return 1; }");
    await staticButton(page).click();
    await empty(page).waitFor();
  } finally {
    await page.close();
  }
});

test("rejects malformed or mismatched successful static responses and permits retry", { timeout: 30000 }, async () => {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const validFinding = { kind: "syntax", code: 1109, line: 1, column: 1, message: "Fixture" };
  const validEnvelope = { language: "javascript", diagnostics: [], truncated: false };
  const cases = [
    { ...validEnvelope, language: "typescript" },
    null,
    { ...validEnvelope, diagnostics: null },
    { ...validEnvelope, diagnostics: [{ ...validFinding, message: { text: "bad" } }] },
    { ...validEnvelope, diagnostics: [{ ...validFinding, line: 0 }] },
    { ...validEnvelope, diagnostics: [{ ...validFinding, kind: "unknown" }] },
    { ...validEnvelope, truncated: "false" },
    { ...validEnvelope, truncated: true },
    { ...validEnvelope, diagnostics: Array(101).fill(validFinding) },
  ];
  try {
    await openScanner(page);
    await codeInput(page).fill("export const good = 1;");
    const error = page.getByText("Invalid static diagnostics response received.", { exact: true });
    const errors = [];
    page.on("pageerror", err => errors.push(err.message));
    for (const payload of cases) {
      const handler = route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(payload) });
      await page.route("**/api/analyze/static", handler);
      try {
        await staticButton(page).click();
        await error.waitFor({ timeout: 3000 });
        assert.equal(await diagnostics(page).count(), 0);
        assert.equal(await empty(page).count(), 0);
        assert.equal(await staticButton(page).isDisabled(), false);
      } finally {
        await page.unroute("**/api/analyze/static", handler);
      }
      await page.locator("#retry-diagnostics-btn").click();
      await empty(page).waitFor({ timeout: 3000 });
      assert.equal(await error.count(), 0);
    }
    await codeInput(page).fill(Array.from({ length: 110 }, (_, i) => `const value${i} = 1;`).join("\n"));
    await staticButton(page).click();
    await page.getByText("JavaScript: 100 shown (more findings exist).", { exact: false }).waitFor();
    assert.equal(await page.getByText(/Line \d+, column \d+ · unused/).count(), 100);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});


test("malformed AI responses cannot crash the scanner or produce misleading ticket actions", { timeout: 30000 }, async () => {
  const valid = {
    hasBugs: true, severity: "high", bugType: "Fixture", summary: "Synthetic valid result",
    vulnerabilities: [{ line: 1, issue: "Fixture issue", suggestion: "Fixture suggestion" }],
    explanation: "Synthetic explanation", suggestedFix: "export const safe = 1;",
    metrics: { securityScore: 0, performanceRating: 100, readabilityScore: 52.5, complexityScore: 70 },
  };
  const cases = [null, { ...valid, metrics: null }, { ...valid, hasBugs: "false" }, { ...valid, hasBugs: false },
    { ...valid, severity: "urgent" }, { ...valid, vulnerabilities: null },
    { ...valid, vulnerabilities: [{ ...valid.vulnerabilities[0], line: -1 }] },
    { ...valid, metrics: { ...valid.metrics, securityScore: 101 } },
    { ...valid, suggestedFix: { code: "not a string" } }];
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openScanner(page);
    let payload = null;
    await page.route("**/api/analyze", route => route.fulfill({
      status: 200, contentType: "application/json", body: JSON.stringify(payload),
    }));
    const error = page.getByText("Invalid AI diagnostics response received.", { exact: true });
    const ticket = page.locator("#create-tracker-ticket-btn");
    for (const malformed of cases) {
      payload = malformed;
      await page.locator("#trigger-analysis-btn").click();
      await error.waitFor({ timeout: 3000 });
      assert.equal(await ticket.count(), 0);
      assert.equal(await page.getByText(/Scan Summary:/).count(), 0);
      payload = valid;
      await page.locator("#retry-diagnostics-btn").click();
      await ticket.waitFor({ timeout: 3000 });
      assert.equal(await error.count(), 0);
    }
    payload = { ...valid, hasBugs: false, severity: "low", bugType: "", vulnerabilities: [], suggestedFix: "" };
    await page.locator("#trigger-analysis-btn").click();
    await page.getByText("Scan Summary: No Bugs Reported", { exact: true }).waitFor();
    assert.equal(await ticket.count(), 0);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test("AI findings outside the scanned source cannot become tracker tickets", { timeout: 30000 }, async () => {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const fixture = {
    hasBugs: true, severity: "medium", bugType: "Fixture", summary: "Synthetic location",
    explanation: "Synthetic explanation", suggestedFix: "export const ok = 1;",
    metrics: { securityScore: 50, performanceRating: 50, readabilityScore: 50, complexityScore: 50 },
  };
  try {
    await openScanner(page);
    await codeInput(page).fill("export const first = 1;\nexport const second = 2;");
    let line = 3;
    await page.route("**/api/analyze", route => route.fulfill({ json: {
      ...fixture, vulnerabilities: [{ line, issue: "Synthetic line finding", suggestion: "Fixture suggestion" }],
    }}));
    const error = page.getByText("Invalid AI diagnostics response received.", { exact: true });
    const ticket = page.locator("#create-tracker-ticket-btn");
    await page.locator("#trigger-analysis-btn").click();
    await error.or(ticket).waitFor({ timeout: 3000 });
    assert.equal(await ticket.count(), 0, "out-of-source finding must not offer a tracker ticket");
    assert.equal(await error.count(), 1);
    line = 2;
    await page.locator("#retry-diagnostics-btn").click();
    await ticket.waitFor({ timeout: 3000 });
    assert.equal(await error.count(), 0);
    await page.getByText("Synthetic line finding", { exact: true }).waitFor();
  } finally { await page.close(); }
});

test("binding syntax findings reach the scanner with the exact line and clear on correction", { timeout: 30000 }, async () => {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  try {
    await openScanner(page);
    await codeInput(page).fill("export const missing;");
    await staticButton(page).click();
    await diagnostics(page).waitFor();
    await page.getByText(/Line 1, column 14 · syntax · TS1155/).waitFor({ timeout: 3000 });
    await codeInput(page).fill("export const x = 1;\nexport const x = 2;");
    await staticButton(page).click();
    await page.getByText("Line 2, column 14 · syntax · TS2451", { exact: true }).waitFor({ timeout: 3000 });
    await codeInput(page).fill("export const x = 1;\nexport const y = 2;");
    await staticButton(page).click();
    await empty(page).waitFor();
  } finally {
    await page.close();
  }
});

test("static findings must refer to a position in the submitted editor snapshot", { timeout: 30000 }, async () => {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const source = 'export const first = "😀";\nexport const second = 2;';
  const lines = source.split("\n");
  const error = page.getByText("Invalid static diagnostics response received.", { exact: true });
  const cases = [
    { line: 3, column: 1 },
    { line: 1, column: lines[0].length + 2 },
    { line: 2, column: lines[1].length + 2 },
  ];
  try {
    await openScanner(page);
    await codeInput(page).fill(source);
    const accepted = [];
    for (const location of cases) {
      const handler = route => route.fulfill({ json: {
        language: "javascript", truncated: false,
        diagnostics: [{ ...location, kind: "syntax", code: 1109, message: "Out-of-source fixture" }],
      } });
      await page.route("**/api/analyze/static", handler);
      try {
        await staticButton(page).click();
        await error.or(diagnostics(page)).waitFor({ timeout: 3000 });
        if (await error.count() === 0) accepted.push(location);
        else {
          assert.equal(await diagnostics(page).count(), 0);
          assert.equal(await page.getByText("Out-of-source fixture").count(), 0);
        }
      } finally {
        await page.unroute("**/api/analyze/static", handler);
      }
      if (await error.count()) await page.locator("#retry-diagnostics-btn").click();
      else await staticButton(page).click();
      await empty(page).waitFor({ timeout: 3000 });
    }
    assert.deepEqual(accepted, [], "impossible positions accepted as successful findings");
    // The real compiler may point to EOF or a line break, not just a character.
    for (const [code, expectedLine, expectedColumn, expectedCode = 1109] of [
      ['export const first = "😀";\nexport const broken =', 2, 'export const broken ='.length + 1],
      ['export const broken =\n', 1, 'export const broken ='.length + 1],
      ['export function f() {\n', 2, 1, 1005],
      ['export function f() {\r\n', 2, 1, 1005],
      ['export const first = "😀"; export const broken =', 1, 'export const first = "😀"; export const broken ='.length + 1],
      ['export const first = 1;\u2028export const second = 2;\u2029export const broken =', 3, 'export const broken ='.length + 1],
    ]) {
      await codeInput(page).fill(code);
      await staticButton(page).click();
      await page.getByText(`Line ${expectedLine}, column ${expectedColumn} · syntax · TS${expectedCode}`, { exact: true }).waitFor({ timeout: 5000 });
      assert.equal(await error.count(), 0);
    }
  } finally { await page.close(); }
});
