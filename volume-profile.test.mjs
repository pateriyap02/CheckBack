import test from "node:test";
import assert from "node:assert/strict";
import { volumeProfile } from "./volume-profile.ts";

const bar = (low, high, volume) => [
  "",
  low,
  high,
  low,
  high,
  null,
  null,
  null,
  volume,
];
const bars = [
  bar(100, 104, 120),
  bar(102, 102, 100),
  bar(102, 104, 20),
  bar(99, 101, 100),
];
test("bins conserve visible volume, POC and 70% area follow the viewport", () => {
  const p = volumeProfile(bars, -1, 2.9, 4);
  assert.deepEqual([...p.bins], [30, 30, 140, 40]);
  assert.equal(p.volume, 240);
  assert.equal(p.peak, 2);
  assert.deepEqual([p.lower, p.upper, p.valueVolume], [2, 3, 180]);
  const next = volumeProfile(bars, 1.01, 30, 5);
  assert.deepEqual([...next.bins], [50, 50, 0, 10, 10]);
  assert.equal(next.volume, 120);
  assert.deepEqual([next.first, next.last], [2, 3]);
});
test("flat bars, highest boundary, empty ranges and old chart data", () => {
  const p = volumeProfile(bars, 1, 1);
  assert.deepEqual([...p.bins], [100]);
  assert.equal(p.base + p.step / 2, 102);
  assert.deepEqual(
    [...volumeProfile([bar(0, 1, 2), bar(1, 1, 7)], 0, 1, 2).bins],
    [1, 8],
  );
  assert.equal(volumeProfile([], 0, 1), null);
  assert.equal(volumeProfile(bars, 4, 7), null);
  assert.equal(volumeProfile([bar(0, 1, 0)], 0, 0), null);
  assert.equal(volumeProfile([bars[0].slice(0, -1)], 0, 0), null);
});
test("all row counts agree with direct candle-by-candle price overlap", () => {
  const data = Array.from({ length: 340 }, (_, i) =>
    bar(100 + (i % 12) / 10, 102 + (i % 19) / 11, i * 73),
  );
  for (const rows of [24, 36, 48, 64]) {
    const p = volumeProfile(data, -2, 500, rows);
    assert.ok(Math.abs(p.bins.reduce((n, x) => n + x, 0) - p.volume) < 1e-6);
    assert.ok(p.valueVolume >= 0.7 * p.volume);
    p.bins.forEach((value, i) => {
      const lo = p.base + p.step * i,
        hi = lo + p.step;
      const expected = data.reduce(
        (sum, [, , h, l, , , , , v]) =>
          sum + (v * Math.max(0, Math.min(h, hi) - Math.max(l, lo))) / (h - l),
        0,
      );
      assert.ok(Math.abs(value - expected) < 1e-6);
    });
  }
});
