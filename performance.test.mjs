import assert from "node:assert/strict";
import { closedPerformance } from "./performance.ts";

const measure = (values, capital = 1000) =>
  closedPerformance(
    values.map((pnl) => ({ pnl, exit: "2026-11-01T12:00" })),
    capital,
  );
const mixed = measure([-100, 0, 200, -50, 100, -50]);
assert.equal(mixed.wins, 2);
assert.equal(mixed.losses, 3);
assert.equal(mixed.averageWin, 150);
assert.equal(mixed.averageLoss, 200 / 3);
assert.equal(mixed.reward, 2.25);
assert.equal(mixed.profitFactor, 1.5);
assert.deepEqual(
  mixed.curve.map((p) => p.amount),
  [0, 100, 100, 0, 50, 0, 50],
);
assert.equal(mixed.curve[1].percent, 10);
assert.equal(mixed.curve[4].percent, (50 / 1100) * 100);
const amounts = measure([-100, 1100, -150]);
assert.equal(amounts.worst.amount, 3);
assert.equal(amounts.worst.percent, 1);
assert.equal(amounts.curve[3].percent, 7.5);
assert.equal(measure([-0.3, 0.1, 0.2]).curve.at(-1).amount, 0);
for (const xs of [[], [0, 0], [1, 1], [-1, -1]]) {
  const out = measure(xs);
  assert.equal(out.reward, null);
  assert.equal(out.profitFactor, xs[0] > 0 ? Infinity : xs[0] < 0 ? 0 : null);
  assert.equal(out.curve.length, xs.length + 1);
}
console.log("Performance calculations passed");

import { byClose } from "./performance.ts";
const closed = [
  { exit: "10:15", pnl: -100 },
  { exit: "10:15", pnl: 150 },
  { exit: "10:30", pnl: -30 },
];
assert.deepEqual(byClose(closed), [
  { exit: "10:15", pnl: 50 },
  { exit: "10:30", pnl: -30 },
]);
assert.equal(closedPerformance(byClose(closed), 1000).curve.at(-1).amount, 30);
assert.equal(closedPerformance(closed, 1000).wins, 1);
