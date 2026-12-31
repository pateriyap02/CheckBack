import json
import unittest
from engine import Run, Rules, calculate, sample
from test_pine import make


class OverridesTest(unittest.TestCase):
    def setUp(self):
        self.base = Run(
            rules=Rules(
                name="default", direction="Long", body=0, mode="Moving average cross"
            ),
            source="Sample",
            symbol="RELIANCE",
            begin="2025-01-06",
            end="2025-02-10",
        )
        self.df = sample(self.base)

    def test_replay(self):
        original = self.base.rules.model_dump_json()

        def run(**settings):
            q = Run(**{**self.base.model_dump(), "overrides": settings})
            out = calculate(q, self.df)
            self.assertEqual(q.rules.model_dump_json(), original)
            self.assertAlmostEqual(out["gross"] - out["charges"], out["net"])
            return out["trades"]

        default = run()
        self.assertTrue(default)
        self.assertTrue(
            all(
                t["side"] == "Long" and "11:00" < t["entry"][11:] <= "14:00"
                for t in default
            )
        )
        override = run(direction="Short", window=(600, 650))
        self.assertTrue(override)
        self.assertTrue(
            all(
                t["side"] == "Short" and "10:00" <= t["entry"][11:] <= "10:50"
                for t in override
            )
        )
        both = run(direction="Both", window=(555, 930))
        self.assertEqual({t["side"] for t in both}, {"Long", "Short"})
        self.assertTrue(any(t["entry"][11:] > "15:00" for t in both))
        self.assertEqual(default, run())
        self.assertEqual(original, self.base.rules.model_dump_json())

    def test_empty_window_is_serializable(self):
        q = Run(**{**self.base.model_dump(), "overrides": {"window": [555, 555]}})
        result = json.loads(json.dumps(calculate(q, self.df), allow_nan=False))
        self.assertEqual(result["trades"], [])
        self.assertEqual(result["net"], 0)
        self.assertEqual(result["dd"], 0)
        self.assertEqual(result["charges"], 0)

    def test_inclusive(self):
        q = Run(
            **{
                **self.base.model_dump(),
                "overrides": {"window": [720, 720], "direction": "Both"},
            }
        )
        trades = calculate(q, self.df)["trades"]
        self.assertTrue(trades)
        self.assertTrue(all(t["entry"][11:] == "12:00" for t in trades))

    def test_pine_reversals(self):
        q = make("""strategy("Test")
if close>open
    strategy.entry("L",strategy.long)
if close<open
    strategy.entry("S",strategy.short)""")
        q = Run(
            **{
                **q.model_dump(),
                "overrides": {"window": [600, 660], "direction": "Short"},
            }
        )
        trades = calculate(q, sample(q))["trades"]
        self.assertTrue(trades)
        self.assertTrue(
            all(
                t["side"] == "Short" and "10:00" <= t["entry"][11:] <= "11:00"
                for t in trades
            )
        )
        self.assertTrue(any(t["reason"] == "Reversal" for t in trades))
