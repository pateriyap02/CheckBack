import { chromium } from "playwright";
import { jump } from "./tradingview.mjs";
import assert from "node:assert/strict";
import { chartTarget } from "./chart-target.ts";
assert.equal(
  new URL(chartTarget("NAM-INDIA", 5, "2026-12-03T09:20").url).searchParams.get(
    "symbol",
  ),
  "NSE:NAM_INDIA",
);
for (const minutes of [
  1, 2, 3, 5, 10, 15, 20, 30, 45, 60, 75, 90, 120, 180, 240, 1440,
]) {
  const last = chartTarget("RELIANCE", minutes, "2026-12-03T15:30");
  const open = new Date(last.open + "Z");
  assert.equal(
    open.getUTCHours() * 60 + open.getUTCMinutes(),
    555 + Math.floor(374 / minutes) * minutes,
  );
  assert.equal(
    new URL(last.url).searchParams.get("interval"),
    minutes === 1440 ? "1D" : String(minutes),
  );
}
assert.equal(
  chartTarget("M&M", 60, "2026-12-03T15:30").open,
  "2026-12-03T15:15",
);
assert.equal(
  chartTarget("RELIANCE", 60, "2026-12-03T14:15").open,
  "2026-12-03T13:15",
);
assert.equal(
  chartTarget("BAJAJ-AUTO", 15, "2026-12-03T09:30").open,
  "2026-12-03T09:15",
);
assert.equal(
  new URL(chartTarget("M&M", 5, "2026-12-03T09:20").url).searchParams.get(
    "symbol",
  ),
  "NSE:M&M",
);
assert.equal(
  new URL(
    chartTarget("BAJAJ-AUTO", 15, "2026-12-03T09:30").url,
  ).searchParams.get("symbol"),
  "NSE:BAJAJ_AUTO",
);
if (process.argv.includes("--live")) {
  const b = await chromium.launch({
    channel: "chrome",
    headless: !process.argv.includes("--visible"),
    chromiumSandbox: true,
  });
  try {
    const p = await b.newPage({ locale: "en-US", viewport: null });
    await jump(p, "RELIANCE", 15, "2026-12-03T12:30");
    await p.waitForTimeout(2800);
    console.log("TradingView date submitted");
    await p.screenshot({ path: "/private/tmp/cb-nav-15.png" });
  } finally {
    await b.close();
  }
}
