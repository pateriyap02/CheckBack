import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// Use the disposable test server, never the user's saved strategy database.
const base = "http://127.0.0.1:8766";
const browser = await chromium.launch({ channel: "chrome" });
const p = await browser.newPage({ viewport: { width: 1280, height: 970 } });
p.setDefaultTimeout(5500);
const problems = [];
p.on("pageerror", (e) => problems.push(e.message));
const button = (name) => p.getByRole("button", { name, exact: true });
const click = async (name) => button(name).click();
const field = (name) => p.getByLabel(name);
const file = p.locator('input[type="file"]');
const source = p.locator("textarea");
const example = await readFile("examples/ema_cross.py", "utf8");
const done = () => p.locator(".dialog").waitFor({ state: "hidden" });
const ready = () => p.locator(".setup .run:enabled").waitFor();
const upload = (name, text) =>
  file.setInputFiles({
    name,
    mimeType: "text/plain",
    buffer: Buffer.from(text),
  });
const run = async (name) => {
  const res = p.waitForResponse(
    (r) => r.url().includes("/api/run") && r.request().method() === "POST",
  );
  await click(name);
  const r = await res;
  const data = (await r.text()).trim().split("\n").map(JSON.parse).at(-1);
  assert.ok(data.config, data.detail);
  await ready();
  return data;
};
try {
  await p.goto(base);
  await ready();
  await click("New strategy");
  await click("Upload Python");
  await upload("bad.txt", "wrong");
  await p.getByText("Choose a Python file ending in .py.").waitFor();
  assert.equal(await source.inputValue(), "");
  await upload("my_script.py", example);
  await field("Strategy name").filter({ visible: true }).waitFor();
  await p.waitForFunction(() =>
    document.querySelector("textarea")?.value.includes("allow_short"),
  );
  assert.equal(await field("Strategy name").inputValue(), "my script");
  await click("Paste Pine Script");
  assert.equal(await source.inputValue(), "");
  await click("Upload Python");
  assert.equal(await source.inputValue(), example);
  await source.fill("import os\ndef strategy(df):\n    return df");
  await click("Check script");
  await p
    .locator(".dialog .warning")
    .filter({ hasText: /Line 1/ })
    .waitFor();
  await upload("my_script.py", example);
  await p.waitForFunction(() =>
    document.querySelector("textarea")?.value.includes("allow_short"),
  );
  await click("Check script");
  await p.getByText("Script supported").waitFor();
  await click("Settings");
  await field("Fast period").fill("12");
  await click("Reset these edits");
  assert.equal(await field("Fast period").inputValue(), "9");
  await field("Fast period").fill("12");
  await field("Allow short").selectOption("False");
  await field("Default candle timeframe").selectOption("15");
  await click("Python");
  const edited = example
    .replace("fast_period=9", "fast_period=12")
    .replace("allow_short=True", "allow_short=False");
  assert.equal(await source.inputValue(), edited);
  const download = p.waitForEvent("download");
  await click("Download .py");
  assert.equal(await readFile(await (await download).path(), "utf8"), edited);
  await click("Save strategy");
  await done();
  const daily = await run("Run backtest");
  assert.equal(daily.config.interval, 15);
  assert.deepEqual(daily.config.rules, {
    name: "my script",
    mode: "Python",
    timeframe: 15,
    python: edited,
  });
  assert.ok(
    daily.trades.length && daily.trades.every((t) => t.side === "Long"),
  );
  await p.getByTitle("Edit strategy").click();
  assert.equal(await field("Fast period").inputValue(), "12");
  await field("Slow period").fill("26");
  await click("Save strategy");
  await done();
  await p.getByTitle("Edit strategy").click();
  assert.equal(await field("Slow period").inputValue(), "26");
  await field("Allow short").selectOption("True");
  await field("Save as copy").check();
  await click("Save copy");
  await done();
  await click("Bucket");
  const stock = p.getByRole("combobox", { name: /Add stocks/ });
  await stock.fill("INFY");
  await stock.press("Enter");
  await button("Remove INFY").waitFor();
  await click("Overnight");
  await click("1Y");
  const bucket = await run("Run bucket");
  assert.equal(bucket.members.length, 2);
  assert.equal(bucket.config.rules.name, "my script (copy)");
  assert.equal(bucket.config.interval, 1440);
  assert.equal(bucket.config.rules.timeframe, 15);
  assert.ok(
    bucket.trades.some(
      (t) => t.side === "Short" && t.entry.slice(0, 10) !== t.exit.slice(0, 10),
    ),
  );
  const short = await run("Short only");
  assert.deepEqual(
    short.trades,
    bucket.trades.filter((t) => t.side === "Short"),
  );
  await click("Strategies");
  await p
    .locator(".item")
    .filter({ hasText: "my script (copy)" })
    .getByText("Edit")
    .click();
  await field("Allow short").waitFor();
  await p.setViewportSize({ width: 365, height: 812 });
  assert.ok(
    await p
      .locator(".dialog")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  );
  await p
    .locator(".dialog")
    .screenshot({ path: "/private/tmp/checkback-py-settings.png" });
  await click("Python");
  assert.ok(
    await p
      .locator(".dialog")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  );
  await p.setViewportSize({ width: 1300, height: 960 });
  await p
    .locator(".dialog")
    .screenshot({ path: "/private/tmp/checkback-py-upload.png" });
  const library = (await (await p.request.get(base + "/api/state")).json())
    .strategies;
  assert.equal(library.filter((s) => s.mode === "Python").length, 2);
  assert.equal(
    library.find((s) => s.name === "my script").python,
    edited.replace("slow_period=21", "slow_period=26"),
  );
  assert.deepEqual(problems, []);
  console.log(
    "Python file validation, parameter editing, download, save, copy, single stock, overnight bucket, direction filter and mobile passed.",
    daily.trades.length,
    bucket.trades.length,
  );
} catch (err) {
  console.error(problems, await p.locator(".warning").allTextContents());
  throw err;
} finally {
  await browser.close();
}
