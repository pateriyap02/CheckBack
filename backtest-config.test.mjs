import assert from "node:assert/strict";
import test from "node:test";
import {
  DAY,
  initialBacktest,
  resetOverrides,
  runRequest,
  setTimeframe,
  strategySnapshot,
} from "./backtest-config.ts";

const initial = () => initialBacktest("2025-01-06", "2025-02-08");
const rules = {
  name: "Example",
  mode: "Bollinger breakout",
  timeframe: 15,
  direction: "Short",
  start: 660,
  last: 840,
  flat: 900,
  stop: "Off",
  body: 0,
  period: 20,
  exit: 50,
  risk: 1,
  deviations: 2,
};
const pine = {
  name: "Script",
  mode: "Pine Script",
  timeframe: DAY,
  pine: 'strategy("Script")\nstrategy.entry("Long", strategy.long)',
};
const settings = {
  ...initial(),
  capital: 250000,
  symbol: "TCS",
  source: "Broker",
  interval: 30,
  cost: 1.5,
  pricing: "Zerodha intraday",
  overrides: { direction: "Long", window: [575, 865] },
};

test("a filtered run takes an independent snapshot of the original strategy", () => {
  for (const strategy of [rules, pine]) {
    const saved = Object.freeze({ ...strategy, id: "saved" });
    const old = structuredClone(settings);
    const run = runRequest(settings, saved);
    assert.deepEqual(run, { ...settings, rules: strategy });
    run.overrides.window[0] = 900;
    run.rules.timeframe = 5;
    assert.deepEqual(settings, old);
    assert.equal(saved.timeframe, strategy.timeframe);
    assert.deepEqual(
      strategySnapshot({ ...saved, ...settings, futureFilter: "test" }),
      strategy,
    );
  }
});

test("new runs and restored defaults have independent filters and preserve other run inputs", () => {
  const one = initial();
  one.overrides.direction = "Long";
  assert.equal(initial().overrides.direction, null);
  const restored = resetOverrides(settings);
  assert.deepEqual(restored, {
    ...settings,
    interval: null,
    overrides: { window: null, direction: null },
  });
  assert.equal(settings.overrides.direction, "Long");
  const daily = setTimeframe(settings, DAY, 15);
  assert.deepEqual(daily.overrides, { window: null, direction: "Long" });
  assert.equal(setTimeframe(settings, 15, 15).interval, null);
  assert.equal(setTimeframe(settings, null, DAY).overrides.window, null);
  assert.deepEqual(settings.overrides.window, [575, 865]);
  assert.equal(
    runRequest({ ...settings, zero_cost: true, cost: "" }, rules).cost,
    0,
  );
});

import { sameBucket } from "./backtest-config.ts";
test("a bucket replaces the single stock for this run only", () => {
  const bucket = {
    name: "Core",
    symbols: ["INFY", "TCS"],
    allocation: "split",
  };
  for (const strategy of [rules, pine]) {
    const config = { ...settings, bucket };
    const request = runRequest(config, strategy);
    assert.ok(!("symbol" in request));
    assert.equal(config.symbol, "TCS");
    assert.deepEqual(request.rules, strategy);
    assert.deepEqual(resetOverrides(config).bucket, bucket);
    assert.ok(sameBucket(config.bucket, request.bucket));
    request.bucket.symbols.pop();
    assert.ok(!sameBucket(config.bucket, request.bucket));
    assert.deepEqual(config.bucket.symbols, ["INFY", "TCS"]);
  }
});

test("Python source and default timeframe are independent of filters and bucket settings", () => {
  const strategy = {
    name: "Python",
    mode: "Python",
    timeframe: 15,
    python: 'def strategy(df):\n    return {"long_entry": df.close > df.open}',
  };
  const saved = Object.freeze({
    ...strategy,
    id: "stored",
    direction: "Short",
    cost: 5,
    pine: "unused",
  });
  const basket = {
    name: "My stocks",
    symbols: ["TCS", "INFY"],
    allocation: "per_stock",
  };
  const daily = setTimeframe(
    { ...settings, bucket: basket },
    DAY,
    strategy.timeframe,
  );
  const request = runRequest(daily, saved);
  assert.deepEqual(request.rules, strategy);
  assert.equal(request.interval, DAY);
  assert.equal(request.overrides.window, null);
  assert.equal(request.overrides.direction, "Long");
  assert.deepEqual(request.bucket, basket);
  assert.equal(saved.timeframe, 15);
});
