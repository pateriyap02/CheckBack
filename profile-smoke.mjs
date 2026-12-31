import assert from "node:assert/strict";
import { chromium, expect } from "@playwright/test";
const browser = await chromium.launch({ channel: "chrome" });
try {
  const p = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.setDefaultTimeout(10000);
  const preview = () =>
    p.waitForResponse((r) => r.url().includes("run?preview"));
  const request = preview();
  await p.goto("http://127.0.0.1:8765/");
  const both = await (await request).json();
  const click = (name) => p.getByRole("button", { name, exact: true }).click();
  const profile = p.locator(".profileBar"),
    volume = p.locator(".profileVolume b"),
    plot = p.locator("#plot");
  await p.locator(".profilePeak b").waitFor();
  await expect(profile).toContainText("70% value area");
  await expect(p.getByLabel("Volume profile rows")).toHaveValue("36");
  const initial = await volume.innerText();
  await p.locator(".sideAudit summary").click();
  await expect(p.locator(".auditRows .selected > b").first()).toHaveText(
    "Both",
  );
  await p
    .locator(".performance")
    .screenshot({ path: "/private/tmp/checkback-direction-summary.png" });
  await plot.screenshot({ path: "/private/tmp/checkback-visible-volume.png" });
  await p.getByLabel("Volume profile rows").selectOption("64");
  await expect(volume).toHaveText(initial);
  const chart = plot.locator(".chart");
  await chart.hover();
  for (let i = 0; i < 4; i++) await p.mouse.wheel(0, -160);
  await expect(volume).not.toHaveText(initial);
  const zoomed = await volume.innerText();
  const box = await chart.boundingBox();
  await p.mouse.down();
  await p.mouse.move(box.x + box.width * 0.85, box.y + box.height / 2, {
    steps: 12,
  });
  await p.mouse.up();
  await expect(volume).not.toHaveText(zoomed);
  const moved = await volume.innerText();
  await click("Volume profile");
  await expect(volume).toHaveCount(0);
  await click("Volume profile");
  await expect(volume).toHaveText(moved);
  await click("Equity");
  await expect(profile).toHaveCount(0);
  await click("Price");
  await expect(volume).toHaveText(initial);
  await expect(p.getByLabel("Volume profile rows")).toHaveValue("64");
  for (const side of ["Short", "Long", "Both"]) {
    const response = preview();
    await click(side === "Both" ? side : side + " only");
    const data = await (await response).json();
    await expect(p.locator(".auditRows .selected > b").first()).toHaveText(
      side,
    );
    assert.deepEqual(data.direction_totals, both.direction_totals);
    assert.deepEqual(
      data.trades,
      both.trades.filter((t) => side === "Both" || t.side === side),
    );
    await expect(volume).toHaveText(initial);
    await expect(p.locator(".auditRows .selected > b").last()).toHaveText(
      "Net " + (await p.locator(".stats strong").first().innerText()),
    );
  }
  for (const width of [1120, 900, 390, 320]) {
    await p.setViewportSize({ width, height: 860 });
    await expect
      .poll(() => p.evaluate(() => document.documentElement.scrollWidth))
      .toBe(width);
    if (width === 390)
      await plot.screenshot({
        path: "/private/tmp/checkback-mobile-volume.png",
      });
  }
  await p.route(
    "**/api/run?preview=true",
    (r) =>
      r.fulfill({ status: 422, json: { detail: "Test preview unavailable" } }),
    { times: 1 },
  );
  await click("Long only");
  await expect(p.getByText("Test preview unavailable")).toBeVisible();
  await expect(p.locator(".pendingFilters > .notice")).toBeVisible();
  for (const selector of [".stats", ".log", ".mc", ".plot"])
    await expect(p.locator(selector)).toBeHidden();
  await click("Long only");
  await expect(p.locator(".stats")).toBeVisible();
  await expect(p.locator(".log tbody tr")).toHaveCount(
    both.direction_totals.Long.count,
  );
  assert.deepEqual(errors, []);
  console.log(
    "Profile visible volume",
    initial,
    "zoomed",
    zoomed,
    "panned",
    moved,
    "· filtered trades, charges, failed preview, recovery and mobile checked",
  );
} finally {
  await browser.close();
}
