import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import { chartTarget } from "./chart-target.ts";
const b = await chromium.launch({ channel: "chrome" });
try {
  const p = await b.newPage();
  p.setDefaultTimeout(6000);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  let target;
  await p.route("**/api/tradingview", async (r) => {
    target = r.request().postDataJSON();
    await r.fulfill({ json: { submitted: true } });
  });
  const preview = p.waitForResponse((r) => r.url().includes("run?preview"));
  await p.goto("http://127.0.0.1:8765/");
  const data = await (await preview).json();
  const sort = p.getByLabel("Sort trade log");
  await p.locator(".mcStats").waitFor();
  const stats = await p.locator(".stats").innerText();
  const mc = await p.locator(".mcStats").innerText();
  const rows = p.locator(".log tbody tr");
  const click = (name) => p.getByRole("button", { name, exact: true }).click();
  for (const value of ["profit", "loss", "recent"]) {
    await sort.selectOption(value);
    const expected = [...data.trades].reverse();
    if (value !== "recent")
      expected.sort((a, b) =>
        value === "profit" ? b.pnl - a.pnl : a.pnl - b.pnl,
      );
    assert.deepEqual(
      (await p.locator("tbody td:last-child").allTextContents()).map((v) =>
        Number(v.replace(/[₹,]/g, "").replace("−", "-")),
      ),
      expected.map((t) => t.pnl),
    );
    assert.equal(await p.locator(".stats").innerText(), stats);
    assert.equal(await p.locator(".mcStats").innerText(), mc);
    if (value !== "recent") {
      const [file] = await Promise.all([
        p.waitForEvent("download"),
        click("Export CSV"),
      ]);
      const lines = fs
        .readFileSync(await file.path(), "utf8")
        .split("\n")
        .slice(1);
      assert.deepEqual(
        lines.map((l) => l.split(",")[0]),
        expected.map((t) => t.entry),
      );
    }
    await rows.first().click();
    const { symbol, interval } = data.config;
    const close = expected[0].entry;
    const { open } = chartTarget(symbol, interval, close);
    await p
      .locator(".tvBar b")
      .filter({ hasText: open.replace("T", " ") })
      .waitFor();
    const bar = data.bars.find((b) => b[0] === close);
    assert.deepEqual(
      (await p.locator(".ohlcv b").allTextContents()).map((x) =>
        Number(x.replace(/[₹,]/g, "")),
      ),
      [bar[1], bar[2], bar[3], bar[4], bar[8]],
    );
    await click("Open in TradingView");
    assert.deepEqual(target, { symbol, interval, close });
    await p.locator(".chart").click({ position: { x: 130, y: 105 } });
    await click("Open in TradingView");
    assert.notEqual(target.close, close);
    assert.ok(data.bars.some((bar) => bar[0] === target.close));
    console.log(value, "verified");
  }
  await p.setViewportSize({ width: 375, height: 812 });
  assert.equal(await p.evaluate(() => document.body.scrollWidth), 375);
  assert.deepEqual(errors, []);
} finally {
  await b.close();
}
