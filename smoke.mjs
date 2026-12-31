import { chromium } from "@playwright/test";
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({
    viewport: { width: 1370, height: 940 },
  });
  page.on("pageerror", (e) => console.error(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") console.log(m.text().slice(0, 160));
  });
  await page.goto("http://127.0.0.1:8765/");
  await page.waitForTimeout(2200);
  console.log((await page.locator("body").innerText()).slice(0, 580));
  await page.screenshot({ path: "/private/tmp/checkback.png" });
  page.setDefaultTimeout(4000);
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  await click("Equity");
  await click("New strategy");
  await page.getByLabel("Strategy name").fill("Test channel");
  await page.getByLabel("Entry rule").selectOption("Channel breakout");
  await click("Save strategy");
  await click("Run backtest");
  await page.locator(".plot p").filter({ hasText: "Test channel" }).waitFor();
  await click("Strategies");
  await click("Backtest");
  await page.locator("tbody tr").first().click();
  await click("Connect broker");
  console.log(await page.locator(".dialog p").innerText());
  await page.locator(".dialog .row button").click();
  await page.setViewportSize({ width: 390, height: 850 });
  console.log(await page.evaluate(() => document.body.scrollWidth));
} finally {
  await browser.close();
}
