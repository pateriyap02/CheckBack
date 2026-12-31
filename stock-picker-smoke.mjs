import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
const b = await chromium.launch({ channel: "chrome" });
try {
  const base = "http://127.0.0.1:8765";
  const p = await b.newPage({ viewport: { width: 1350, height: 930 } });
  p.setDefaultTimeout(8000);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.route("**/api/run", (r) =>
    r.continue({ url: r.request().url() + "?preview=true" }),
  );
  let count = 0;
  p.on("request", (r) => {
    if (new URL(r.url()).pathname === "/api/run") count++;
  });
  const state = p.waitForResponse((r) => r.url().endsWith("/api/state"));
  await p.goto(base);
  const data = await (await state).json();
  assert.equal(data.stocks.length, 750);
  assert.equal(new Set(data.symbols).size, 750);
  assert.deepEqual(
    data.stocks.map((s) => s.symbol),
    data.symbols,
  );
  await p.locator(".stats").waitFor();
  const stock = p.getByRole("combobox", { name: /NSE stock/ });
  const options = p.locator("#stock-list li");
  const start = p.getByRole("button", { name: "Run backtest", exact: true });
  assert.equal(await stock.inputValue(), "RELIANCE");
  await stock.click();
  assert.equal(await options.count(), 750);
  await stock.fill("mahindra");
  assert.ok((await options.count()) > 1);
  const next = await options.nth(1).locator("b").textContent();
  await stock.press("ArrowDown");
  await stock.press("Enter");
  assert.equal(await stock.inputValue(), next);
  await stock.fill("zzzz-notreal");
  await p.getByText(/No stocks found/).waitFor();
  await p.getByRole("button", { name: "Short only", exact: true }).click();
  await p.getByText(/Select a matching NSE stock/).waitFor();
  assert.equal(await p.locator(".stats").isVisible(), false);
  assert.equal(count, 1);
  await stock.click();
  await stock.press("Enter");
  await stock.press("Escape");
  assert.equal(await stock.inputValue(), next);
  assert.equal(count, 1);
  async function check(query, symbol, click = false) {
    await stock.fill(query);
    assert.equal(await options.first().locator("b").textContent(), symbol);
    if (click) await options.first().click();
    else await stock.press("Enter");
    assert.equal(await stock.inputValue(), symbol);
    assert.equal(await stock.getAttribute("aria-expanded"), "false");
  }
  await check("m&m", "M&M");
  await check("360 one", "360ONE");
  await check("multi commodity", "MCX", true);
  await check("nAm india", "NAM-INDIA", true);
  await check("Rail Titagarh", "TITAGARH");
  assert.equal(await p.locator(".stats").isVisible(), false);
  const submit = async (symbol) => {
    const result = p.waitForResponse((r) => r.url().includes("run?preview"));
    await start.click();
    const response = await result;
    assert.equal(response.status(), 200);
    const out = await response.json();
    await p.locator(".setup .run:enabled").waitFor();
    assert.equal(out.config.symbol, symbol);
    assert.equal(
      out.coverage.instrument,
      symbol + "-" + data.stocks.find((s) => s.symbol === symbol).series,
    );
    assert.ok(
      (await p.locator(".candleCoverage summary").innerText()).includes(
        out.coverage.instrument,
      ),
    );
    assert.ok((await p.locator(".plot h2").innerText()).includes(symbol));
    return out.config;
  };
  const cfg = await submit("TITAGARH");
  const invalid = await p.request.post(base + "/api/run?preview=true", {
    headers: { Origin: base, "X-CheckBack": "1" },
    data: { ...cfg, symbol: "DUMMYINXGN" },
  });
  assert.equal(invalid.status(), 400);
  await check("sigmaadv", "SIGMAADV");
  await submit("SIGMAADV");
  await check("bagmane prime", "BAGMANE", true);
  await submit("BAGMANE");
  await stock.fill("reli");
  const photo = async (filename) => {
    await stock.scrollIntoViewIfNeeded();
    const { x, y, width } = await p.locator(".stockPicker").boundingBox();
    await p.screenshot({
      path: "/private/tmp/cb-stock-" + filename + ".png",
      clip: { x: x - 6, y: y - 5, width: width + 12, height: 430 },
    });
  };
  await photo("desktop");
  await stock.press("Escape");
  await p.setViewportSize({ width: 320, height: 820 });
  await stock.fill("bank");
  assert.equal(await p.evaluate(() => document.body.scrollWidth), 320);
  await photo("mobile");
  await stock.press("Escape");
  assert.equal(await stock.inputValue(), "BAGMANE");
  await stock.fill("nonexistingcompanyxx");
  assert.equal(count, 4);
  await start.click();
  await p.getByText(/No stocks found/).waitFor();
  assert.equal(count, 4);
  await stock.press("Escape");
  assert.equal(await stock.inputValue(), "BAGMANE");
  assert.deepEqual(errors, []);
  console.log(
    "Verified 750 stocks, ticker and name search, arrows, Escape, Enter, clicks, unknown symbol handling, mobile width and EQ, BE, RR sample runs.",
  );
} finally {
  await b.close();
}
