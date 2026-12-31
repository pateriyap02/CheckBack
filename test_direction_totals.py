from unittest import TestCase

from engine import DAY, Overrides, Rules, Run, calculate, sample
from fees import CAPPED, FLAT, LEGACY
from test_pine import SCRIPT, make


def paise(rupees):
    return round(rupees * 100)


class DirectionTotals(TestCase):
    def compare(self, q):
        raw = sample(q)
        original = q.model_dump_json()

        def run(direction):
            selection = Overrides(direction=direction, window=q.overrides.window)
            return calculate(q.model_copy(update={"overrides": selection}), raw)

        both = run("Both")
        totals = both["direction_totals"]
        for side in ("Long", "Short", "Both"):
            out = run(side) if side != "Both" else both
            expected = [
                t for t in both["trades"] if side == "Both" or t["side"] == side
            ]
            self.assertEqual(out["trades"], expected)
            self.assertEqual(out["bars"], both["bars"])
            self.assertEqual(out["direction_totals"], totals)
            self.assertEqual(totals[side]["count"], len(expected))
            for k in ("net", "charges", "gross"):
                field = "pnl" if k == "net" else k
                self.assertEqual(paise(out[k]), sum(paise(t[field]) for t in expected))
                self.assertEqual(totals[side][k], out[k])
            for k, v in out["fees"].items():
                self.assertEqual(paise(v), sum(paise(t["fees"][k]) for t in expected))
            self.assertEqual(
                sum(map(paise, out["fees"].values())), paise(out["charges"])
            )
            equity = peak = dd = 0
            for t in expected:
                equity += paise(t["pnl"])
                peak = max(peak, equity)
                dd = max(dd, peak - equity)
            self.assertEqual(paise(out["dd"]), dd)
        for k in ("net", "charges", "gross"):
            self.assertEqual(
                paise(totals["Long"][k]) + paise(totals["Short"][k]), paise(both[k])
            )
        self.assertEqual(q.model_dump_json(), original)
        return both

    def test_builder_with_daily_rounded_charges(self):
        for interval, pricing, zero in [
            (1, FLAT, False),
            (5, CAPPED, False),
            (15, LEGACY, False),
            (60, FLAT, True),
            (DAY, FLAT, False),
        ]:
            with self.subTest(interval=interval):
                q = Run(
                    source="Sample",
                    symbol="RELIANCE",
                    begin="2025-01-06",
                    end="2025-02-14",
                    rules=Rules(
                        name="Default short",
                        mode="Moving average cross",
                        direction="Short",
                        period=4,
                        exit=7,
                        stop="Off",
                        body=0,
                    ),
                    interval=interval,
                    zero_cost=zero,
                    pricing=pricing,
                    cost=1.57,
                    overrides={"window": [570, 900]},
                )
                out = self.compare(q)
                self.assertEqual({t["side"] for t in out["trades"]}, {"Short", "Long"})
                self.assertEqual(out["charges"] == 0, zero)
                native = calculate(q, sample(q))
                self.assertEqual({t["side"] for t in native["trades"]}, {"Short"})

    def test_pine_reversal_fills_and_one_sided(self):
        q = make("""strategy("Two directions")
if close>open
    strategy.entry("L",strategy.long)
if close<open
    strategy.entry("S",strategy.short)""")
        q.overrides.window = (590, 900)
        out = self.compare(q)
        self.assertTrue(any(t["reason"] == "Reversal" for t in out["trades"]))
        self.assertEqual({t["side"] for t in out["trades"]}, {"Long", "Short"})
        long_only = self.compare(make(SCRIPT))
        self.assertGreater(len(long_only["trades"]), 0)
        self.assertEqual(long_only["direction_totals"]["Short"]["count"], 0)
