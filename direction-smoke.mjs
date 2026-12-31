import assert from "node:assert/strict";
import { chromium } from "playwright";
const browser = await chromium.launch({ channel: "chrome" });
try {
  const p = await browser.newPage();
  p.setDefaultTimeout(10000);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  const source =
    'strategy("Reversal test")\nif close>open\n    strategy.entry("L",strategy.long)\nif close<open\n    strategy.entry("S",strategy.short)';
  const dual = {
    name: "Two sided test",
    mode: "Pine Script",
    id: "dual",
    pine: source,
  };
  const one = {
    ...dual,
    id: "single",
    name: "One sided test",
    pine: source.replace(
      'strategy.entry("S",strategy.short)',
      'strategy.close("L")',
    ),
  };
  const short = {
    name: "Short default test",
    mode: "Moving average cross",
    id: "short",
    direction: "Short",
    timeframe: 15,
    body: 0,
    period: 5,
    exit: 9,
  };
  // Only change the fixtures in this browser. No edits to stored strategies or runs.
  await p.route("**/api/state", async (r) => {
    const res = await r.fetch(),
      data = await res.json();
    const bb = data.strategies.find((s) => s.id === "bb");
    data.strategies.push(dual, one, { ...bb, ...short });
    await r.fulfill({ json: data });
  });
  await p.route("**/api/run", (r) =>
    r.continue({ url: r.request().url() + "?preview=true" }),
  );
  await p.goto("http://127.0.0.1:8765/");
  await p.locator(".stats").waitFor();
  const card = p.locator(".setup");
  const choose = (id) => card.locator("select").first().selectOption(id);
  const click = (name) => p.getByRole("button", { name, exact: true }).click();
  const pressed = async (name) =>
    assert.equal(
      await card
        .locator('.directionControl [aria-pressed="true"]')
        .textContent(),
      name,
    );
  const money = (s) => Number(s.replace(/[₹,]/g, "").replace("−", "-"));
  async function check(action, rule, side) {
    const response = p.waitForResponse((r) =>
      r.url().includes("/api/run?preview"),
    );
    if (typeof action === "string") await click(action);
    else await action();
    const req = await response;
    assert.equal(req.status(), 200);
    const run = await req.json();
    await p.locator(".setup .run:enabled").waitFor();
    assert.equal(await p.locator("section > .notice").count(), 0);
    assert.equal(run.config.rules.name, rule.name);
    if (rule.pine) assert.equal(run.config.rules.pine, rule.pine);
    assert.equal(run.config.overrides.direction, side);
    const active = side ?? rule.direction ?? "Both";
    await pressed(active === "Both" ? "Both" : active + " only");
    const entries = run.trades.map((t) => t.side);
    assert.ok(entries.every((s) => active === "Both" || s === active));
    const longs = entries.filter((s) => s === "Long").length;
    assert.equal(
      await p.locator(".sideCounts").textContent(),
      "Long " + longs + " · Short " + (entries.length - longs),
    );
    assert.deepEqual(
      await p.locator(".log tbody td:first-child").allTextContents(),
      entries.slice().reverse(),
    );
    const values = await p.locator(".stats strong").allTextContents();
    assert.equal(
      money(values[0]),
      run.trades.reduce((a, t) => a + Math.round(t.pnl * 100), 0) / 100,
    );
    assert.equal(+values[3], entries.length);
    if (entries.length >= 2) {
      await p.locator(".mcStats").waitFor();
      assert.ok(
        (await p.locator(".mc p").first().textContent()).includes(
          active === "Both" ? "Both directions" : active + " only",
        ),
      );
    }
    return run;
  }
  await choose("single");
  await click("1W");
  const empty = await check("Short only", one, "Short");
  assert.equal(empty.trades.length, 0);
  assert.match(
    await p.locator(".log p").textContent(),
    /no short entry command/,
  );
  assert.equal((await p.locator(".stats strong").allTextContents())[4], "—");
  assert.equal(await p.locator(".mcStats").count(), 0);
  const single = await check("Long only", one, "Long");
  assert.ok(single.trades.length > 0);
  assert.deepEqual((await check("Both", one, "Both")).trades, single.trades);
  await choose("short");
  await pressed("Short only");
  const both = await check("Both", short, "Both");
  assert.equal(both.config.interval, 15);
  assert.equal(both.config.rules.direction, "Short");
  assert.equal(new Set(both.trades.map((t) => t.side)).size, 2);
  const restored = await check("Restore strategy defaults", short, null);
  assert.ok(restored.trades.length > 0);
  await choose("dual");
  await pressed("Both");
  await click("15 min");
  await card.getByLabel("Assume zero brokerage and taxes").check();
  const stock = card.getByRole("combobox", { name: /NSE stock/ });
  await stock.fill("TITAGARH");
  await stock.press("Enter");
  const two = await check("Both", dual, "Both");
  assert.equal(two.config.symbol, "TITAGARH");
  assert.equal(two.config.interval, 15);
  assert.equal(two.charges, 0);
  assert.equal(new Set(two.trades.map((t) => t.side)).size, 2);
  for (const side of ["Short", "Long"]) {
    const r = await check(side + " only", dual, side);
    assert.ok(r.trades.length);
    assert.ok(r.trades.some((t) => t.reason === "Reversal"));
    assert.equal(r.charges, 0);
  }
  await check(
    () => card.getByLabel("Entry time from (IST)").selectOption("10:00"),
    dual,
    "Long",
  );
  const timed = await check("Short only", dual, "Short");
  assert.deepEqual(timed.config.overrides.window, [600, 930]);
  assert.ok(
    timed.trades.length &&
      timed.trades.every((t) => t.entry.slice(11) >= "10:00"),
  );
  assert.deepEqual(
    (await check("Run backtest", dual, "Short")).trades,
    timed.trades,
  );
  await click("1 day");
  await click("6M");
  const daily = await check("Long only", dual, "Long");
  assert.equal(daily.config.interval, 1440);
  assert.equal(daily.config.overrides.window, null);
  assert.ok(daily.trades.length);
  assert.ok((await check("Short only", dual, "Short")).trades.length);
  assert.deepEqual(errors, []);
  console.log(
    "Switching strategies, one-sided scripts, Pine reversals, overrides, fees, timestamps, daily mode, trade log and Monte Carlo verified",
  );
} finally {
  await browser.close();
}
