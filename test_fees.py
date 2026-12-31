import unittest
from fees import Charges, FLAT, CAPPED, LEGACY
from engine import calculate, sample
import test_engine


class FeeTests(unittest.TestCase):
    def test_flat(self):
        t = Charges(FLAT, 0).book(1, 1, 100, 110, 1000)
        self.assertEqual(
            t["fees"],
            {
                "Brokerage": 40,
                "STT": 28,
                "NSE incl. IPFT": 6.45,
                "SEBI": 0.21,
                "GST": 8.4,
                "Stamp duty": 3,
                "Extra costs": 0,
            },
        )
        self.assertEqual(t["charges"], 86.06)
        self.assertEqual(t["pnl"], 9913.94)
        self.assertEqual(t, Charges(FLAT, 0).book(1, -1, 110, 100, 1000))

    def test_small_order(self):
        self.assertEqual(
            Charges(CAPPED, 0).book(1, 1, 100, 110, 100)["fees"]["Brokerage"], 6.30
        )
        self.assertEqual(
            Charges(FLAT, 0).book(1, 1, 100, 110, 100)["fees"]["Brokerage"], 40
        )
        self.assertEqual(Charges(LEGACY, 1).book(1, 1, 100, 110, 100)["charges"], 2.10)

    def test_daily_rounding(self):
        a = Charges(FLAT, 0)
        self.assertEqual(
            [a.book(d, 1, 100, 100, 20)["fees"]["STT"] for d in [1, 1, 2]], [1, 0, 1]
        )

    def test_same_trades(self):
        q = test_engine.test_run()
        df = sample(q)
        results = [
            calculate(q.model_copy(update={"pricing": mode}), df)
            for mode in [LEGACY, CAPPED, FLAT]
        ]

        def fills(r):
            return [
                tuple(
                    t[k]
                    for k in (
                        "entry",
                        "exit",
                        "side",
                        "price",
                        "fill",
                        "qty",
                        "reason",
                        "gross",
                    )
                )
                for t in r["trades"]
            ]

        for r in results:
            self.assertEqual(fills(r), fills(results[0]))
            self.assertAlmostEqual(r["gross"] - r["charges"], r["net"])
            self.assertAlmostEqual(sum(r["fees"].values()), r["charges"])
        self.assertGreater(results[2]["charges"], 0)
        self.assertNotIn("pricing", q.rules.model_dump())
