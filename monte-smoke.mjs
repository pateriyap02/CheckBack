import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
const b = await chromium.launch({ channel: "chrome" });
try {
  const p = await b.newPage();
  p.setDefaultTimeout(6500);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("console", (m) => {
    if (m.type() === "error") console.log(m.text().slice(0, 140));
  });
  await p.goto("http://127.0.0.1:8765/");
  const click = (name) => p.getByRole("button", { name, exact: true }).click();
  const money = (s) => Number(s.replace(/[₹,]/g, "").replace("−", "-"));
  async function check() {
    await p.locator(".setup .run:enabled").waitFor();
    await p.locator(".mcStats").waitFor();
    const metrics = await p.locator(".stats strong").allTextContents();
    assert.equal(
      await p.locator(".fanRead b").textContent(),
      "Trade " + metrics[3],
    );
    assert.equal(
      money(await p.locator(".mcCompare strong").last().textContent()),
      money(metrics[0]),
    );
    const totals = await p.locator(".fees summary b").allTextContents();
    if (totals.length) {
      const amounts = (await p.locator(".mcCompare strong").allTextContents()).map(
        money,
      );
      assert.deepEqual(amounts.slice(0, 2), totals.map(money));
      assert.equal(
        await p.locator(".fan polyline").count(),
        amounts[1] === 0 ? 2 : 3,
      );
    }
    console.log(await p.locator(".mc p").first().innerText(), "verified");
    return p.locator(".mcStats").innerText();
  }
  const first = await check();
  await click("Long only");
  await check();
  await click("Short only");
  await check();
  await click("Both");
  assert.equal(await check(), first);
  await p.getByLabel("Simulation paths").selectOption("10000");
  await check();
  await p.locator(".mc").screenshot({ path: "/private/tmp/mc-check.png" });
  await p.setViewportSize({ width: 390, height: 840 });
  assert.equal(await p.evaluate(() => document.body.scrollWidth), 390);
  await click("Strategies");
  await click("Backtest");
  await check();
  assert.deepEqual(errors, []);
} finally {
  await b.close();
}
