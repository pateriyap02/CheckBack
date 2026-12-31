import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { simulate, replay } from "./simulation.ts";
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 960 },
  });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  const request = page.waitForResponse((r) => r.url().includes("run?preview"));
  await page.goto("http://127.0.0.1:8765/");
  const run = await (await request).json();
  const pnl = run.trades.map((t) => t.pnl);
  const stats = page.locator(".performance .stats");
  const mc = page.locator(".mc");
  const click = (name) => mc.getByRole("button", { name, exact: true }).click();
  const ready = () => mc.locator(".mcStats").waitFor();
  const select = async (label, value) => {
    await mc.getByLabel(label, { exact: true }).selectOption(value);
    await ready();
  };
  const vals = async () => mc.locator(".mcStats b").allTextContents();
  const money = (s) => +s.replace(/[₹,]/g, "").replace("−", "-");
  await ready();
  const before = await stats.innerText();
  const first = await vals();
  assert.equal(await mc.locator(".fan g path").count(), 25);
  await select("Visible sample paths", "100");
  assert.equal(await mc.locator(".fan g path").count(), 100);
  await click("Inspect path");
  const path = mc.getByLabel("Path number", { exact: true });
  const getSource = async () =>
    (await mc.locator("tbody td:nth-child(2)").allTextContents()).map(
      (s) => +s.slice(1) - 1,
    );
  const initial = await getSource();
  const details = simulate(pnl, 5000);
  assert.deepEqual(initial, [...replay(pnl, details, 0).order.slice(0, 6)]);
  await click("Next steps");
  assert.deepEqual(await getSource(), [
    ...replay(pnl, details, 0).order.slice(6, 12),
  ]);
  await click("Next path");
  assert.equal(await path.inputValue(), "2");
  await click("Previous path");
  await click("New combinations");
  await ready();
  assert.notDeepEqual(await getSource(), initial);
  assert.equal(await mc.locator(".fan g path").count(), 100);
  await click("Reset to set 1");
  await ready();
  assert.deepEqual(await getSource(), initial);
  assert.deepEqual(await vals(), first);
  await select("Jump to a path", "6");
  assert.equal(
    money(await mc.locator(".mcPicker span b").last().innerText()),
    Math.max(...details.drops),
  );
  await select("Jump to a path", "0");
  assert.equal(
    money(await mc.locator(".mcPicker span b").first().innerText()),
    Math.min(...details.finals),
  );
  await select("Simulation paths", "25000");
  await path.fill("25000");
  await path.press("Enter");
  await select("Visible sample paths", "10");
  assert.deepEqual(await getSource(), [
    ...replay(pnl, simulate(pnl, 25000), 24999).order.slice(0, 6),
  ]);
  await mc.screenshot({ path: "/private/tmp/mc-inspect.png" });
  await select("Simulation paths", "1000");
  assert.equal(await path.inputValue(), "1");
  await click("Final P&L");
  assert.ok((await mc.locator(".mcBins button").count()) > 1);
  await mc.locator(".mcBins button").first().focus();
  assert.match(
    await mc.locator(".mcDist .row b").first().innerText(),
    /Final net P&L/,
  );
  await mc.screenshot({ path: "/private/tmp/mc-distribution.png" });
  await select("Trade sampling method", "shuffle");
  assert.equal(await mc.locator(".mcBins button").count(), 1);
  assert.equal(money((await vals())[1]), run.net);
  await click("Max drawdown");
  assert.ok((await mc.locator(".mcBins button").count()) > 1);
  await click("New combinations");
  await ready();
  assert.ok(
    await mc
      .getByRole("group", { name: "Maximum drawdown distribution" })
      .isVisible(),
  );
  await click("P&L paths");
  for (const [method, k] of [
    ["block3", 3],
    ["block5", 5],
  ]) {
    await select("Trade sampling method", method);
    const ids = await getSource();
    for (let i = 1; i < ids.length; i++)
      if (i % k) assert.equal(ids[i], ids[i - 1] + 1);
  }
  const slider = mc.getByRole("slider");
  await slider.focus();
  await slider.press("Home");
  assert.equal(await mc.locator(".fanRead b").innerText(), "Trade 0");
  await slider.press("End");
  assert.equal(
    await mc.locator(".fanRead b").innerText(),
    "Trade " + pnl.length,
  );
  for (const width of [1100, 940, 801, 750, 390, 320]) {
    await page.setViewportSize({ width, height: 840 });
    for (const tab of ["P&L paths", "Max drawdown", "Final P&L"]) {
      await click(tab);
      assert.equal(
        await mc.evaluate((el) => el.scrollWidth <= el.clientWidth),
        true,
        "overflow " + width + " " + tab,
      );
      assert.equal(await page.evaluate(() => document.body.scrollWidth), width);
      if (width === 390 && tab === "P&L paths")
        await mc.screenshot({ path: "/private/tmp/mc-small.png" });
    }
  }
  assert.equal(await stats.innerText(), before);
  assert.deepEqual(errors, []);
  console.log(
    "Path selection, trade steps, seed reset, sampling methods, both distributions, keyboard and 320–1100 px screens passed.",
  );
} finally {
  await browser.close();
}
