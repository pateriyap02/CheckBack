import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
const b = await chromium.launch({ channel: "chrome" });
try {
  const p = await b.newPage();
  p.setDefaultTimeout(5000);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  let copy;
  await p.route("**/api/strategy/*", async (r) => {
    const body = r.request().postDataJSON();
    assert.ok(r.request().url().endsWith("/new"));
    copy = { ...body, id: "testcopy" };
    await r.fulfill({ json: copy.id });
  });
  await p.route("**/api/state", async (r) => {
    const response = await r.fetch();
    const d = await response.json();
    if (copy) d.strategies.push(copy);
    await r.fulfill({ json: d });
  });
  await p.route("**/api/run", (r) =>
    r.continue({ url: r.request().url() + "?preview=true" }),
  );
  await p.goto("http://127.0.0.1:8765/");
  const click = (name) => p.getByRole("button", { name, exact: true }).click();
  await click("Strategies");
  await p
    .locator(".item")
    .filter({ hasText: "EMA crossover" })
    .getByText("Edit")
    .first()
    .click();
  const field = p.getByLabel("Fast period");
  assert.equal(await field.inputValue(), "9");
  await field.fill("12");
  await click("Reset these edits");
  assert.equal(await field.inputValue(), "9");
  await field.fill("12");
  await p.getByLabel("Slow period").fill("27");
  await click("Check script");
  await p.getByText("Script supported").waitFor();
  await click("Pine Script");
  assert.match(await p.locator("textarea").inputValue(), /ema\(close, 12\)/);
  await click("Settings");
  await p.getByLabel("Save as copy").check();
  await click("Save copy");
  await p.locator(".dialog").waitFor({ state: "hidden" });
  assert.match(copy.pine, /ema\(close, 27\)/);
  await p
    .locator(".item")
    .filter({ hasText: "EMA crossover (copy)" })
    .getByText("Use strategy")
    .click();
  await click("Run backtest");
  await p
    .locator(".plot p")
    .filter({ hasText: "EMA crossover (copy)" })
    .waitFor();
  assert.deepEqual(errors, []);
  console.log("Settings, reset, script, copy and preview passed");
} finally {
  await b.close();
}
