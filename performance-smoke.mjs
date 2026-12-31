import assert from "node:assert/strict";
import { chromium } from "playwright";
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 980 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(9000);
  await page.route("**/api/run", (r) =>
    r.continue({ url: r.request().url() + "?preview=true" }),
  );
  const preview = page.waitForResponse((r) => r.url().includes("run?preview"));
  await page.goto("http://127.0.0.1:8765/");
  const panel = page.locator("#plot");
  const views = panel.getByRole("group", { name: "Chart view" });
  const active = () => views.locator('[aria-pressed="true"]').allTextContents();
  const slider = panel.getByRole("slider");
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  const money = (s) => Number(s.replace(/[₹,]/g, "").replace("−", "-"));
  async function check(response) {
    assert.equal(response.status(), 200);
    const run = await response.json();
    await page.locator(".setup .run:enabled").waitFor();
    const rows = run.trades;
    const winners = rows.filter((t) => t.pnl > 0),
      losers = rows.filter((t) => t.pnl < 0);
    const sum = (ts) => ts.reduce((a, t) => a + Math.round(t.pnl * 100), 0);
    const w = sum(winners),
      l = -sum(losers);
    const values = await page
      .locator(".performance .stats strong")
      .allTextContents();
    if ((await active())[0] === "Price") await click("Drawdown");
    assert.deepEqual(await active(), ["Drawdown"]);
    assert.equal(
      await page
        .locator(".performance .ddPlot, #plot .chart, #plot .tvBar")
        .count(),
      0,
    );
    assert.equal(
      values[4],
      w && l
        ? "1 : " + ((w * losers.length) / l / winners.length).toFixed(2)
        : "—",
    );
    assert.equal(values[5], l ? (w / l).toFixed(2) : w ? "∞" : "—");
    assert.equal(+values[3], rows.length);
    if (rows.length) {
      assert.equal(
        money(await panel.locator(".ddInfo b span").innerText()),
        -run.dd || 0,
      );
      assert.equal(Number(await slider.getAttribute("max")), rows.length);
    } else {
      assert.equal(await slider.count(), 0);
      assert.equal(await panel.locator(".ddEmpty").count(), 1);
    }
    console.log("Verified", rows.length, "trades");
    return run;
  }
  await views.waitFor();
  assert.deepEqual(await active(), ["Price"]);
  assert.deepEqual(await views.getByRole("button").allTextContents(), [
    "Price",
    "Equity",
    "Drawdown",
  ]);
  await click("Equity");
  assert.deepEqual(await active(), ["Equity"]);
  await panel.locator(".chart canvas").first().waitFor();
  assert.equal(await panel.locator(".tvBar, .ddPlot").count(), 0);
  await click("Drawdown");
  const sample = await check(await preview);
  await panel.screenshot({ path: "/private/tmp/cb-chart-views.png" });
  const initial = await panel.locator(".ddPlot path").last().getAttribute("d");
  await page.getByLabel("Sort trade log").selectOption("loss");
  assert.equal(
    initial,
    await panel.locator(".ddPlot path").last().getAttribute("d"),
  );
  await click("%");
  let balance = sample.config.capital,
    peak = balance,
    worstDrop = 0;
  for (const row of sample.trades) {
    balance += row.pnl;
    peak = Math.max(peak, balance);
    worstDrop = Math.max(worstDrop, ((peak - balance) / peak) * 100);
  }
  assert.equal(
    await panel.locator(".ddInfo b span").innerText(),
    "−" + worstDrop.toFixed(2) + "%",
  );
  await slider.focus();
  await slider.press("Home");
  assert.equal(
    (await slider.getAttribute("aria-valuenow")) ?? (await slider.inputValue()),
    "0",
  );
  await slider.press("End");
  assert.equal(await slider.inputValue(), await slider.getAttribute("max"));
  await click("₹");
  async function change(action) {
    const response = page.waitForResponse(
      (r) => r.url().includes("api/run") && r.request().method() === "POST",
    );
    await action();
    return check(await response);
  }
  for (const label of ["Long only", "Short only", "Restore strategy defaults"])
    await change(() => click(label));
  await page.getByLabel("Assume zero brokerage and taxes").check();
  assert.equal((await change(() => click("Run backtest"))).charges, 0);
  assert.equal(
    (
      await change(() =>
        page.getByLabel("Entry time to (IST)").selectOption("09:15"),
      )
    ).trades.length,
    0,
  );
  await change(() => click("Restore strategy defaults"));
  for (const width of [1280, 1024, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 840 });
    assert.equal(await page.evaluate(() => document.body.scrollWidth), width);
    assert.equal(
      await views.evaluate((el) => el.scrollWidth <= el.clientWidth),
      true,
    );
    if (width === 390)
      await panel.screenshot({
        path: "/private/tmp/cb-chart-views-mobile.png",
      });
  }
  await page.locator(".log tbody tr").first().click();
  assert.deepEqual(await active(), ["Price"]);
  await panel.locator(".tvBar").waitFor();
  await click("Drawdown");
  await slider.waitFor();
  await click("Price");
  assert.equal(await slider.count(), 0);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
