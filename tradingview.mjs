import { chromium } from "playwright";

import { chartTarget } from "./chart-target.ts";
import { pathToFileURL } from "node:url";
export async function jump(page, symbol, interval, close, opening) {
  const { open: stamp, url } = chartTarget(symbol, interval, close, opening);
  page.setDefaultTimeout(10000);
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 25000 });
  const clock = page.getByText(/^\d\d:\d\d:\d\d UTC/).first();
  await clock.waitFor({ timeout: 20000 });
  await clock.click();
  const exchange = page.getByText("Exchange", { exact: true }).last();
  await exchange.click({ timeout: 4500 });
  await page
    .getByText(/^\d\d:\d\d:\d\d UTC\+5:30/)
    .first()
    .waitFor({ timeout: 5000 });

  await page.keyboard.press("Alt+g");
  const day = page.getByPlaceholder("YYYY-MM-DD").first();
  await day.waitFor();
  const inputs = page.locator("input:visible");
  const tm = inputs.last();
  await day.fill(stamp.slice(0, 10));
  await day.press("Tab");
  if (interval !== 1440) {
    await tm.fill(stamp.slice(11, 16));
    await tm.press("Tab");
  }
  if (
    (await day.inputValue()) !== stamp.slice(0, 10) ||
    (interval !== 1440 && (await tm.inputValue()) !== stamp.slice(11, 16))
  )
    throw Error("Unexpected date format");
  await page.getByText("Go to", { exact: true }).last().click();
  await day.waitFor({ state: "hidden" });
}

// Start a fresh Chrome window only on an explicit local request. Leave the
// chart available to the user after navigation and exit when they close it.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [symbol, interval, close, opening] = process.argv.slice(2);
  const browser = await chromium.launch({
    channel: "chrome",
    headless: false,
    chromiumSandbox: true,
  });
  const page = await browser.newPage({ locale: "en-US", viewport: null });
  page.on("close", () => {
    if (browser.contexts().every((c) => !c.pages().length))
      void browser.close();
  });
  try {
    await jump(page, symbol, Number(interval), close, Number(opening) || 555);
    console.log("submitted");
  } catch {
    console.log("manual");
  }
}
