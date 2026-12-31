import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
const b = await chromium.launch({ channel: "chrome" });
try {
  const p = await b.newPage({ viewport: { width: 1380, height: 940 } });
  p.setDefaultTimeout(13000);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  const fixture = {
    name: "Daily test",
    id: "localpine",
    timeframe: 1440,
    mode: "Pine Script",
    pine: 'strategy("Daily test")\nif close > open\n    strategy.entry("L",strategy.long)\nif close < open\n    strategy.close("L")',
  };
  const copies = [];
  await p.route("**/api/state", async (r) => {
    const response = await r.fetch(),
      data = await response.json();
    const bb = data.strategies.find((s) => s.id === "bb");
    data.strategies.push(
      { ...bb, id: "test15", timeframe: 15, name: "15 minute test" },
      fixture,
      ...copies,
    );
    await r.fulfill({ json: data });
  });
  await p.route("**/api/strategy/*", async (r) => {
    const record = r.request().postDataJSON();
    const id = "test" + copies.length;
    copies.push({ ...record, id });
    await r.fulfill({ json: id });
  });
  await p.route("**/api/run", (r) =>
    r.continue({ url: r.request().url() + "?preview=true" }),
  );
  const card = p.locator(".setup");
  const group = card.getByRole("group", { name: "Candle timeframe" });
  const click = (name) => p.getByRole("button", { name, exact: true }).click();
  const pressed = async (label) =>
    assert.deepEqual(
      await group.locator('[aria-pressed="true"]').allTextContents(),
      [label],
    );
  const strategy = card.locator("select").first();
  const tradeMode = async (expected) =>
    assert.deepEqual(
      await card
        .getByRole("group", { name: "Trade mode" })
        .locator('[aria-pressed="true"]')
        .allTextContents(),
      [expected],
    );
  const wait = () => card.locator("button.run:enabled").waitFor();
  const run = async (action = "Run backtest") => {
    const resp = p.waitForResponse((r) => r.url().includes("run?preview="));
    await click(action);
    const response = await resp;
    assert.equal(response.status(), 200);
    const data = await response.json();
    await wait();
    assert.equal(await p.locator("section > .notice").count(), 0);
    return data;
  };
  await p.goto("http://127.0.0.1:8765/");
  await p.locator(".stats").waitFor();
  await pressed("Strategy default · 5 min");
  await group.screenshot({ path: "/private/tmp/cb-timeframes.png" });
  assert.equal(await group.getByRole("button").count(), 17);
  const sizes = [
    1, 2, 3, 5, 10, 15, 20, 30, 45, 60, 75, 90, 120, 180, 240, 1440,
  ];
  for (const n of sizes) {
    const label =
      n === 1440 ? "1 day" : n % 60 === 0 ? n / 60 + " hr" : n + " min";
    await click(label);
    await pressed(n === 5 ? "Strategy default · 5 min" : label);
    await tradeMode(n === 1440 ? "Overnight" : "Intraday");
    const data = await run();
    assert.equal(data.config.interval, n);
    assert.equal(data.bars.length, Math.ceil(375 / n) * data.days);
    assert.equal(data.config.rules.timeframe ?? 5, 5);
    assert.equal(await p.locator(".entryFilter").count(), Number(n !== 1440));
    assert.ok((await p.locator("#plot h2").innerText()).includes(label));
  }
  console.log("All 16 intervals and session lengths verified");
  await strategy.selectOption("test15");
  await pressed("Strategy default · 15 min");
  const orig = await run();
  assert.equal(orig.config.interval, 15);
  await click("2 min");
  await click("Collapse candle timeframe");
  assert.equal(await group.isVisible(), false);
  assert.equal(
    await card.locator("#current-frame").innerText(),
    "Override · 2 min",
  );
  const override = await run();
  assert.deepEqual(override.config.rules, orig.config.rules);
  assert.equal(override.config.interval, 2);
  await card.getByLabel("Entry time from (IST)").selectOption("10:01");
  await wait();
  await click("Overnight");
  await tradeMode("Overnight");
  assert.equal(
    await card.locator("#current-frame").innerText(),
    "Override · 1 day",
  );
  assert.equal(await card.locator(".entryFilter").count(), 0);
  const overnight = await run("Long only");
  assert.equal(overnight.config.interval, 1440);
  assert.deepEqual(overnight.config.rules, orig.config.rules);
  assert.deepEqual(overnight.config.overrides, {
    direction: "Long",
    window: null,
  });
  await click("Intraday");
  await tradeMode("Intraday");
  assert.equal(
    await card.getByLabel("Entry time from (IST)").inputValue(),
    "10:01",
  );
  const resumed = await run();
  assert.equal(resumed.config.interval, 2);
  assert.equal(resumed.config.overrides.direction, "Long");
  assert.deepEqual(resumed.config.rules, orig.config.rules);
  await click("Overnight");
  await run();
  const restored = await run("Restore strategy defaults");
  assert.equal(restored.config.interval, 15);
  assert.deepEqual(restored.config.rules, orig.config.rules);
  assert.equal(
    await card.locator("#current-frame").innerText(),
    "Default · 15 min",
  );
  await card
    .getByRole("button", { name: "Expand candle timeframe" })
    .press("Enter");
  await pressed("Strategy default · 15 min");
  await click("30 min");
  await strategy.selectOption("localpine");
  await pressed("Strategy default · 1 day");
  await tradeMode("Overnight");
  await click("Intraday");
  await pressed("5 min");
  await click("Overnight");
  await pressed("Strategy default · 1 day");
  await click("6M");
  const pine = await run();
  assert.equal(pine.config.interval, 1440);
  assert.equal(pine.config.rules.pine, fixture.pine);
  assert.ok(
    pine.trades.some((t) => t.entry.slice(0, 10) !== t.exit.slice(0, 10)),
  );
  assert.ok(pine.trades.some((t) => t.reason === "Pine close"));
  const held = pine.trades.filter(
    (t) => t.entry.slice(0, 10) !== t.exit.slice(0, 10),
  ).length;
  assert.equal(
    await p.locator(".overnightCount").innerText(),
    `1 day · ${held} of ${pine.trades.length} held overnight`,
  );
  assert.equal(pine.trades.filter((t) => t.reason === "Session end").length, 0);
  await p
    .locator(".setup")
    .screenshot({ path: "/private/tmp/cb-daily-config.png" });
  await click("30 min");
  const pineOverride = await run();
  assert.equal(pineOverride.config.interval, 30);
  assert.deepEqual(pineOverride.config.rules, pine.config.rules);
  assert.ok(
    pineOverride.trades.every(
      (t) => t.entry.slice(0, 10) === t.exit.slice(0, 10),
    ),
  );
  await card.getByTitle("Edit strategy").click();
  const defaults = p.getByLabel("Default candle timeframe");
  assert.equal(await defaults.inputValue(), "1440");
  await defaults.selectOption("75");
  await p.getByLabel("Save as copy").check();
  await click("Save copy");
  await p.locator(".dialog").waitFor({ state: "hidden" });
  await pressed("Strategy default · 75 min");
  assert.equal(copies[0].pine, fixture.pine);
  assert.equal(copies[0].timeframe, 75);
  await p.setViewportSize({ width: 320, height: 810 });
  await click("1 min");
  await pressed("1 min");
  assert.equal(await p.evaluate(() => document.body.scrollWidth), 320);
  await group.screenshot({ path: "/private/tmp/cb-frame-narrow.png" });
  await click("Collapse candle timeframe");
  const toggle = card.locator(".frameToggle");
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  assert.ok(await toggle.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await toggle.screenshot({ path: "/private/tmp/cb-frame-closed.png" });
  await click("Expand candle timeframe");
  await pressed("1 min");
  await click("Strategies");
  await click("Backtest");
  await pressed("1 min");
  assert.deepEqual(await p.locator("nav .tabs button").allTextContents(), [
    "Backtest",
    "Strategies",
  ]);
  assert.deepEqual(errors, []);
  console.log(
    "Default, restore, switching, navigation, Pine daily overnight and intraday, edit copy and mobile verified",
  );
} finally {
  await b.close();
}
