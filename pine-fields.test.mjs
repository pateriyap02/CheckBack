import { pineFields, applyFields, pineEntrySide } from "./pine-fields.ts";
import assert from "node:assert/strict";
const source = `//@version=6
strategy("Do not change 9",overlay=true)
period=input.int(9,"Fast length",minval=2,maxval=80)
active=input.bool(true,"Allow longs")
src=input.source(close,"Price")
a=ta.ema(src,period)
b=ta.sma(close,21) // keep 21 in this comment
if ta.crossover(a,b) and active
    strategy.entry("L",strategy.long)
if ta.crossunder(a,b)
    strategy.close("L")`;
const fields = pineFields(source);
assert.equal(pineEntrySide(source), "Long");
assert.equal(
  pineEntrySide(source + '\n// strategy.entry("S",strategy.short)'),
  "Long",
);
assert.equal(
  pineEntrySide(
    'strategy("strategy.long")\nstrategy.entry(id="S", direction=strategy.short)',
  ),
  "Short",
);
assert.equal(
  pineEntrySide(source + '\nstrategy.entry("S",strategy.short)'),
  null,
);
const updates = {};
for (const [label, v] of Object.entries({
  "Fast length": "10",
  "B period": "35",
  "Entry · a / b": "ta.cross",
  "Allow longs": "false",
  Price: "high",
})) {
  const f = fields.find((f) => f.label === label);
  assert.ok(f, label);
  updates[f.start] = v;
}
assert.equal(
  applyFields(source, fields, updates),
  source
    .replace("int(9", "int(10")
    .replace("close,21", "close,35")
    .replace("ta.crossover", "ta.cross")
    .replace("bool(true", "bool(false")
    .replace("source(close", "source(high"),
);
assert.equal(applyFields(source, fields, {}), source);
assert.equal(fields.find((f) => f.label === "Fast length").min, 2);
console.log("Parameter edits, input constraints, comments and reset verified");
