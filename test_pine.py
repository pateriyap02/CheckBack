import unittest
from engine import Run, PineRules, calculate, sample
from pine import signals
import polars as pl
import json

SCRIPT = """//@version=6
strategy("Example", overlay=true)
fast = ta.ema(close, input.int(9, "Fast"))
slow = ta.sma(close, 20)
plot(fast)
plot(slow)
if ta.crossover(fast, slow)
    strategy.entry("L", strategy.long)
if ta.crossunder(fast, slow)
    strategy.close("L")
"""


def make(code):
    return Run(
        rules=dict(name="Example", mode="Pine Script", pine=code),
        source="Sample",
        symbol="RELIANCE",
        begin="2025-01-06",
        end="2025-01-10",
    )


class PineTest(unittest.TestCase):
    def test_roundtrip(self):
        q = make(SCRIPT)
        self.assertEqual(
            Run.model_validate_json(q.model_dump_json()).rules.pine, SCRIPT
        )
        result = calculate(q, sample(q))
        self.assertTrue(result["trades"])
        self.assertTrue(any(t["reason"] == "Pine close" for t in result["trades"]))
        json.dumps(result, allow_nan=False)

    def test_prices(self):
        q = make("""strategy("demo")
if close > open
    strategy.entry("S",strategy.short)
if close < open
    strategy.close("S")""")
        df = (
            sample(q)
            .head(5)
            .with_columns(
                pl.Series("open", [100.0, 102.0, 103.0, 104.0, 105.0]),
                pl.Series("close", [101.0, 100.0, 100.0, 104.0, 106.0]),
            )
        )
        t = calculate(q, df)["trades"][0]
        self.assertEqual((t["price"], t["fill"], t["side"]), (102, 103, "Short"))

    def test_bb_and_history(self):
        q = make("""strategy("bb")
[b,u,l] = ta.bb(close, 20, 2)
x = ta.rsi(close,14)
if close > u and close > close[1] and x > 50
    strategy.entry("B",strategy.long)
if close < b
    strategy.close_all()""")
        self.assertTrue(calculate(q, sample(q))["trades"])

    def test_unsupported(self):
        for stmt in [
            'strategy.exit("x",stop=close)',
            "import os",
            'open("file")',
            'request.security("X", "D", close)',
            'strategy.entry("L",strategy.long,qty=2)',
            "x=close[-1]",
        ]:
            with self.assertRaisesRegex(ValueError, "Line 11"):
                make(SCRIPT + stmt)

    def test_rules_separate(self):
        q = make(SCRIPT)
        self.assertEqual(set(q.rules.model_dump()), {"pine", "name", "mode"})
