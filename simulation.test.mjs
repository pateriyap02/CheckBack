import {
  simulate,
  replay,
  histogram,
  DEFAULT_SEED,
  MAX_PATHS,
} from "./simulation.ts";
import assert from "node:assert/strict";
for (const v of [123.45, -34.56, 0]) {
  const r = simulate([v, v, v], 1000);
  const total = Math.round(v * 300) / 100;
  const end = r.points.at(-1);
  assert.deepEqual(
    [end.low, end.median, end.high, end.actual],
    [total, total, total, total],
  );
  assert.equal(r.drawdown, Math.max(0, -total));
  assert.equal(r.loss, Number(v < 0));
}
const r = simulate([-10, 10], 10000);
assert.ok(Math.abs(r.loss - 0.25) < 0.02);
assert.equal(r.drawdown, 20);
assert.equal(r.points.at(-1).median, 0);
assert.deepEqual(r, simulate([-10, 10], 10000));
assert.throws(() => simulate([], 1000));
const many = simulate(
  Array.from({ length: 1701 }, (_, i) => (i % 2 ? -1 : 1)),
  1000,
);
assert.equal(many.points.length, 241);
assert.equal(many.points.at(-1).actual, 1);
assert.equal(many.points.at(-1).trade, 1701);
console.log("Simulation checks passed");
const paired = simulate([21.55, -44.78, 12.06], 1000, 732941, [23, -42, 14.01]);
assert.deepEqual(
  paired.points.map((p) => [p.gross, p.actual]),
  [
    [0, 0],
    [23, 21.55],
    [-19, -23.23],
    [-4.99, -11.17],
  ],
);
const netOnly = simulate([21.55, -44.78, 12.06], 1000);
assert.deepEqual(
  paired.points.map(({ gross, ...p }) => p),
  netOnly.points.map(({ gross, ...p }) => p),
);
assert.ok(netOnly.points.every((p) => p.gross === p.actual));
assert.equal(paired.loss, netOnly.loss);
assert.equal(paired.drawdown, netOnly.drawdown);
assert.equal(many.points.at(-1).gross, 1);
console.log("Gross and net checkpoints verified");

const pnl = [-38.01, 14, 20.2, 31, 0, -4.99, -12, 8.99, 5.73, -9.78, 10];
for (const mode of ["resample", "shuffle", "block3", "block5"]) {
  const data = simulate(pnl, 201, DEFAULT_SEED, pnl, mode);
  const exact = Array.from({ length: data.paths }, (_, id) =>
    replay(pnl, data, id),
  );
  const indices = pnl.map((_, i) => i);
  for (const [id, one] of exact.entries()) {
    assert.equal(one.order.length, pnl.length);
    assert.ok(one.order.every((i) => i < pnl.length));
    assert.equal(one.net.at(-1), data.finals[id]);
    assert.equal(Math.max(...one.drawdown), data.drops[id]);
    if (id < 100) assert.deepEqual(one.line, data.samples[id]);
    if (mode === "shuffle") {
      assert.deepEqual(
        [...one.order].sort((a, b) => a - b),
        indices,
      );
      assert.equal(data.finals[id], data.points.at(-1).actual);
    }
    if (mode.startsWith("block")) {
      const k = Number(mode.at(-1));
      for (let i = 1; i < one.order.length; i++)
        if (i % k) assert.equal(one.order[i], one.order[i - 1] + 1);
    }
  }
  assert.ok(new Set(exact.map((x) => x.order.join(","))).size > 1);
  assert.ok(new Set(data.drops).size > 1);
  assert.equal(new Set(data.finals).size === 1, mode === "shuffle");
  const sortedFinals = Array.from(data.finals).sort((a, b) => a - b);
  assert.deepEqual(
    Array.from(data.ranked, (i) => data.finals[i]),
    sortedFinals,
  );
  for (const p of data.points) {
    const totals = exact.map((e) => e.net[p.trade]).sort((a, b) => a - b);
    assert.equal(p.loss, totals.filter((t) => t < 0).length / data.paths);
    assert.deepEqual(
      [p.low, p.lower, p.median, p.upper, p.high],
      [5, 25, 50, 75, 95].map(
        (q) => totals[Math.ceil((data.paths * q) / 100) - 1],
      ),
    );
  }
  for (const outcomes of [data.finals, data.drops]) {
    const bins = histogram(outcomes);
    assert.equal(
      bins.reduce((sum, b) => sum + b.count, 0),
      data.paths,
    );
    for (const bin of bins) {
      assert.ok(bin.to < 0 || bin.from >= 0);
      assert.equal(
        bin.count,
        outcomes.filter((n) => n >= bin.from && n <= bin.to).length,
      );
    }
  }
}
assert.throws(() => simulate(pnl, MAX_PATHS + 1));
assert.throws(() => simulate(pnl, 100, DEFAULT_SEED, pnl, "invalid"));
assert.throws(() =>
  simulate([1, 2, 3], 100, DEFAULT_SEED, [1, 2, 3], "block3"),
);
const extended = simulate(pnl, MAX_PATHS);
assert.deepEqual(extended.samples, simulate(pnl, 1000).samples);
assert.notDeepEqual(
  extended.samples,
  simulate(pnl, 1000, DEFAULT_SEED + 1).samples,
);
const long = Array.from({ length: 2433 }, (_, i) => (i % 2 ? 2.99 : -1.55));
const longRun = simulate(long, 5000);
const lastPath = replay(long, longRun, 4999);
assert.equal(Math.max(...lastPath.drawdown), longRun.drops[4999]);
assert.equal(lastPath.net.at(-1), longRun.finals[4999]);
assert.equal(lastPath.line.length, 241);
console.log(
  "Path replay, all sampling methods, rankings, histogram bins, percentiles, seeds, 25k paths and 2,433-trade run verified",
);
