from unittest import TestCase
from unittest.mock import patch
from datetime import date
from fastapi import HTTPException
from broker import Angel
from universe import STOCKS


class StockUniverseTests(TestCase):
    def test_snapshot(self):
        self.assertEqual(len(STOCKS), 750)
        self.assertNotIn("DUMMYINXGN", STOCKS)
        self.assertEqual(STOCKS["RELIANCE"]["name"], "Reliance Industries Ltd.")
        self.assertEqual(set(s["series"] for s in STOCKS.values()), {"EQ", "BE", "RR"})
        self.assertEqual(list(STOCKS), sorted(STOCKS))

    @patch("broker.time.sleep")
    def test_exact_series(self, _):
        day = date(2025, 1, 6)
        for symbol in ["RELIANCE", "NAM-INDIA", "M&M", "360ONE", "SIGMAADV", "BAGMANE"]:
            with self.subTest(symbol=symbol):
                correct = symbol + "-" + STOCKS[symbol]["series"]
                mismatched = symbol + ("-BE" if correct.endswith("-EQ") else "-EQ")
                angel = Angel()
                with patch.object(angel, "call") as call:
                    call.side_effect = [
                        [
                            {"tradingsymbol": mismatched, "symboltoken": "wrong"},
                            {"tradingsymbol": correct, "symboltoken": "right"},
                        ],
                        [[f"{day}T09:15:00+05:30", 100, 102, 99, 101, 250]],
                    ]
                    frames = []
                    angel.download(symbol, [(day, day)], frames, None)
                    self.assertEqual(
                        call.call_args_list[0].args[1]["searchscrip"], symbol
                    )
                    self.assertEqual(call.call_args.args[1]["symboltoken"], "right")
                    self.assertEqual(len(frames), 1)

    def test_no_match(self):
        angel = Angel()
        with patch.object(
            angel,
            "call",
            return_value=[{"tradingsymbol": "OMNI-EQ", "symboltoken": "1"}],
        ):
            with self.assertRaises(HTTPException) as err:
                angel.download("OMNI", [], [], None)
            self.assertEqual(err.exception.status_code, 404)
