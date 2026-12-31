import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "@playwright/test";

// Exercise the library and saved runs using a disposable test database only.
const url = "http://127.0.0.1:8766/";
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1400, height: 960 } });
page.setDefaultTimeout(10000);
const errors = [];
page.on("pageerror", (e) => {
  errors.push(e.message);
  console.error(e.message);
});
const click = (name) => page.getByRole("button", { name, exact: true }).click();
const byLabel = (name) => page.getByLabel(name, { exact: true });
const ready = () => page.locator(".setup .run:enabled").waitFor();
const add = async (symbol) => {
  const search = page.getByRole("combobox", { name: /Add stocks/ });
  await search.fill(symbol);
  await search.press("Enter");
  await page
    .getByRole("button", { name: "Remove " + symbol, exact: true })
    .waitFor();
};
const amount = (s) => Number(s.replace(/[₹,]/g, "").replace("−", "-"));
const check = async (action) => {
  const response = page.waitForResponse((r) =>
    r.url().includes("progress=true"),
  );
  await click(action);
  const res = await response;
  const lines = (await res.text()).trim().split("\n").map(JSON.parse);
  const run = lines.pop();
  assert.ok(run.members, run.detail);
  assert.deepEqual(
    lines.map((v) => v.symbol),
    run.config.bucket.symbols,
  );
  await ready();
  await page.locator(".stats").waitFor();
  const metrics = await page.locator(".stats strong").allTextContents();
  assert.equal(amount(metrics[0]), run.net);
  assert.equal(amount(metrics[2]), run.dd);
  assert.equal(+metrics[3], run.trades.length);
  assert.equal(await page.locator(".log tbody tr").count(), run.trades.length);
  assert.deepEqual(
    await page.locator(".log tbody td:first-child").allTextContents(),
    run.trades.map((t) => t.symbol).reverse(),
  );
  assert.equal(
    await page.locator(".breakdown tbody tr").count(),
    run.members.length,
  );
  return run;
};
try {
  await page.goto(url);
  await ready();
  await click("Bucket");
  await click("Clear all");
  assert.ok(await page.locator(".setup .run").isDisabled());
  await byLabel("Bucket name").fill("Core " + Date.now().toString().slice(-6));
  for (const s of ["RELIANCE", "HCLTECH", "INFY", "INFY"]) await add(s);
  assert.equal(await page.locator(".stockChips button").count(), 3);
  await click("Save bucket");
  await page.getByRole("button", { name: "Bucket saved" }).waitFor();
  const savedId = await byLabel("Saved buckets").inputValue();
  await click("New bucket");
  await byLabel("Saved buckets").selectOption(savedId);
  assert.equal(await page.locator(".stockChips button").count(), 3);
  await click("1M");
  const sample = await check("Run bucket");
  assert.equal(sample.total_capital, 300000);
  await page.locator(".mcStats").waitFor();
  assert.match(
    await page.locator(".mc p").first().textContent(),
    /Whole bucket/,
  );
  await click("Drawdown");
  const dd = page.locator(".ddInfo b span");
  assert.equal(amount(await dd.textContent()), -sample.dd);
  await click("Price");
  await byLabel("Price chart for").selectOption("INFY");
  await page.locator(".ohlcv").waitFor();
  await click("HCLTECH");
  await page.locator(".ohlcv").waitFor();
  const member = sample.members.find((m) => m.symbol === "HCLTECH");
  assert.equal(
    amount((await page.locator(".stats strong").allTextContents())[0]),
    member.net,
  );
  assert.equal(await page.locator(".log tbody tr").count(), member.count);
  await click("Show whole bucket");
  await click("Overnight");
  await click("1Y");
  const overnight = await check("Run bucket");
  assert.equal(overnight.config.interval, 1440);
  assert.equal(overnight.config.overrides.window, null);
  assert.deepEqual(overnight.config.rules, sample.config.rules);
  const checkHeld = async (trades) => {
    const held = trades.filter(
      (t) => t.entry.slice(0, 10) !== t.exit.slice(0, 10),
    ).length;
    assert.equal(
      await page.locator(".overnightCount").innerText(),
      trades.length
        ? `1 day · ${held} of ${trades.length} held overnight`
        : "Overnight · 1 day",
    );
  };
  await checkHeld(overnight.trades);
  await click("INFY");
  await checkHeld(overnight.trades.filter((t) => t.symbol === "INFY"));
  await click("Show whole bucket");
  await click("Intraday");
  await click("1M");
  await click("Split equally");
  await byLabel("Assume zero brokerage and taxes").check();
  const both = await check("Both");
  assert.equal(both.total_capital, 100000);
  assert.equal(both.capital_per_stock, 33333);
  assert.equal(both.charges, 0);
  for (const side of ["Long", "Short"]) {
    const one = await check(side + " only");
    assert.deepEqual(
      one.trades,
      both.trades.filter((t) => t.side === side),
    );
  }
  await click("Broker");
  await page.locator('input[type="date"]').nth(0).fill("2026-11-12");
  await page.locator('input[type="date"]').nth(1).fill("2026-12-11");
  const broker = await check("Run bucket");
  assert.equal(broker.config.source, "Broker");
  assert.ok(
    broker.members.every((m) => m.coverage.cached && !m.coverage.downloaded),
  );
  assert.equal(broker.candles, 3 * (16 * 72 + 5 * 75));
  assert.equal(broker.gaps + broker.dropped, 0);
  assert.match(
    await page.locator(".bucketCoverage summary").first().textContent(),
    /3\/3 verified/,
  );
  await page.locator(".bucketCoverage summary").first().click();
  await page.locator(".bucketCoverage .candleCoverage summary").first().click();
  const coverage = await page.locator(".bucketCoverage").innerText();
  assert.match(coverage, /1,527 of 1,527/);
  assert.match(coverage, /15:15 IST on 16 days/);
  assert.match(coverage, /2026-11-24/);
  assert.doesNotMatch(coverage, /shorter session|intraday gap/);
  await page.locator(".bucketCoverage summary").first().click();
  assert.ok(broker.trades.length > 0);
  await byLabel("Sort trade log").selectOption("profit");
  const exportReady = page.waitForEvent("download");
  await click("Export CSV");
  const csv = await readFile(await (await exportReady).path(), "utf8");
  assert.ok(csv.startsWith("Symbol,Entry close IST"));
  assert.equal(csv.split("\n").length, broker.trades.length + 1);
  assert.deepEqual(
    csv
      .trim()
      .split("\n")
      .slice(1)
      .map((row) => +row.split(",")[7]),
    broker.trades.map((t) => t.pnl).sort((a, b) => b - a),
  );
  await byLabel("Sort trade log").selectOption("recent");
  const t = broker.trades.at(-1);
  await page.locator(".log tbody tr").first().click();
  await page.locator(".ohlcv").waitFor();
  assert.equal(await byLabel("Price chart for").inputValue(), t.symbol);
  assert.match(
    await page.locator(".tvBar b").textContent(),
    new RegExp(t.entry.slice(11)),
  );
  await page.setViewportSize({ width: 375, height: 780 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.setViewportSize({ width: 1400, height: 960 });
  await click("Sample");
  await click("Both");
  await ready();
  await click("6M");
  await click("Run bucket");
  await ready();
  await page.locator(".logPager").waitFor();
  assert.equal(await page.locator(".log tbody tr").count(), 250);
  const n = Number(
    await page.locator(".log > .row > span").first().textContent(),
  );
  assert.ok(n > 250);
  await click("Next");
  assert.match(await page.locator(".logPager span").textContent(), /^251/);
  const fileReady = page.waitForEvent("download");
  await click("Export CSV");
  const exported = await readFile(await (await fileReady).path(), "utf8");
  assert.equal(exported.trim().split("\n").length, n + 1);
  console.log("Export includes all", n, "trades across pages.");
  await click("1M");
  await click("Remove HCLTECH");
  await click("Update bucket");
  await page.getByRole("button", { name: "Bucket saved" }).waitFor();
  await click("Delete bucket");
  await click("Delete");
  await ready();
  await click("Single stock");
  await click("Run backtest");
  await page.getByRole("heading", { name: "Results", exact: true }).waitFor();
  await page.locator(".ohlcv").waitFor();
  assert.equal(await page.locator(".bucketHeading").count(), 0);
  // A still-running single-stock server advertises no bucket support.
  await page.route("**/api/state", async (route) => {
    const reply = await route.fetch();
    const data = await reply.json();
    delete data.buckets;
    await route.fulfill({ json: data });
  });
  await page.reload();
  await ready();
  await click("Bucket");
  await byLabel("Bucket name").fill("Browser test " + Date.now());
  await add("HCLTECH");
  await add("INFY");
  await click("Save bucket");
  await page.getByRole("button", { name: "Bucket saved" }).waitFor();
  const clientId = await byLabel("Saved buckets").inputValue();
  assert.match(clientId, /^browser-/);
  await page.reload();
  await ready();
  await click("Bucket");
  await byLabel("Saved buckets").selectOption(clientId);
  await click("1M");
  await click("Run bucket");
  await ready();
  await page.locator(".breakdown").waitFor();
  const verifyParity = async (run) => {
    const values = await page.locator(".stats strong").allTextContents();
    assert.equal(amount(values[0]), run.net);
    assert.equal(amount(values[2]), run.dd);
    assert.equal(+values[3], run.trades.length);
    assert.deepEqual(
      await page.locator(".log tbody td:first-child").allTextContents(),
      run.trades.map((t) => t.symbol).reverse(),
    );
    assert.deepEqual(
      (await page.locator(".log tbody td:last-child").allTextContents()).map(
        amount,
      ),
      run.trades.map((t) => t.pnl).reverse(),
    );
    assert.deepEqual(
      (
        await page.locator(".breakdown tbody td:last-child").allTextContents()
      ).map(amount),
      run.members.map((m) => m.net),
    );
  };
  await verifyParity(sample);
  await click("Split equally");
  await byLabel("Assume zero brokerage and taxes").check();
  await click("Broker");
  await page.locator('input[type="date"]').nth(0).fill("2026-11-12");
  await page.locator('input[type="date"]').nth(1).fill("2026-12-11");
  await click("Short only");
  await ready();
  await page.locator(".stats").waitFor();
  await verifyParity(broker);
  await click("INFY");
  await page.locator(".ohlcv").waitFor();
  assert.equal(
    await page.locator(".log tbody tr").count(),
    broker.members.find((m) => m.symbol === "INFY").count,
  );
  await page.unroute("**/api/state");
  await page.reload();
  await ready();
  await click("Bucket");
  await byLabel("Saved buckets").selectOption(clientId);
  await click("Save to CheckBack");
  await page.getByRole("button", { name: "Bucket saved" }).waitFor();
  assert.ok(
    !(await byLabel("Saved buckets").inputValue()).startsWith("browser-"),
  );
  await click("Delete bucket");
  await click("Delete");
  await ready();
  await click("Broker");
  await add("TCS");
  await click("Run bucket");
  await ready();
  await page
    .locator(".setup .warning")
    .filter({ hasText: /Bucket stopped at TCS.*missing.*No partial result/ })
    .waitFor();
  assert.equal(await page.locator(".stats").count(), 0);
  console.log(
    "Browser and server aggregation match for both sample and broker candles. CSV and saved list transfer passed.",
  );
  assert.deepEqual(errors, []);
  console.log(
    "Saved bucket, chart switch, direction totals, single-stock return and mobile width passed.",
    broker.members.map((m) => [m.symbol, m.candles, m.count]),
  );
} catch (e) {
  console.log(await page.locator(".warning, .notice").allTextContents());
  throw e;
} finally {
  await browser.close();
}
