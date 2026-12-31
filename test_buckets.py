import gzip
import json
import os
import runpy
import uuid
from contextlib import chdir
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from fastapi import HTTPException
from pydantic import ValidationError

from buckets import calculate_bucket, combined_drawdown, paise
from engine import DAY, Rules, Run, StockBucket, calculate, sample
from test_pine import SCRIPT

SYMBOLS = ["RELIANCE", "INFY", "TCS"]


def request(**params):
    fields = {
        "bucket": {"name": "Core", "symbols": SYMBOLS},
        "capital": 100000,
        "rules": Rules(
            name="Test", mode="Moving average cross", exit=7, period=5, body=0
        ),
        "source": "Sample",
        "begin": "2025-01-06",
        "end": "2025-01-31",
        "overrides": {"direction": "Both", "window": [615, 870]},
    }
    return Run(**{**fields, **params})


def evaluate(q):
    out = calculate(q, sample(q))
    out["coverage"] = {"first": out["bars"][0][0]}
    return out


class Buckets(TestCase):
    def test_validation(self):
        for symbols in [[], ["TCS", "TCS"], ["TCS", "UNKNOWN"]]:
            with self.assertRaises(ValidationError):
                request(bucket={"name": "Bad", "symbols": symbols})
        with self.assertRaises(ValidationError):
            request(symbol="TCS")
        with self.assertRaises(ValidationError):
            request(
                capital=2,
                bucket={"name": "Core", "symbols": SYMBOLS, "allocation": "split"},
            )

    def test_equal_time_exits_do_not_introduce_drawdown(self):
        closing = [
            {"exit": "1", "pnl": -100},
            {"exit": "1", "pnl": 150},
            {"exit": "2", "pnl": -30},
        ]
        self.assertEqual(combined_drawdown(closing), 30)
        self.assertEqual(combined_drawdown([closing[1], closing[0], closing[2]]), 30)

    def test_matches_independent_runs_and_direction_filters(self):
        for params in [
            {},
            {
                "interval": 15,
                "bucket": {"name": "Core", "symbols": SYMBOLS, "allocation": "split"},
            },
            {
                "rules": {
                    "name": "Pine",
                    "mode": "Pine Script",
                    "pine": SCRIPT,
                    "timeframe": 5,
                },
                "zero_cost": True,
            },
            {"interval": DAY, "pricing": "Zerodha intraday"},
        ]:
            both = None
            for direction in ["Both", "Long", "Short"]:
                q = request(
                    **params, overrides={"direction": direction, "window": [615, 870]}
                )
                before = q.model_dump_json()
                charts = {}
                *steps, result = calculate_bucket(q, evaluate, charts.__setitem__)
                self.assertEqual([step["symbol"] for step in steps], SYMBOLS)
                self.assertEqual(q.model_dump_json(), before)
                split = q.bucket.allocation == "split"
                capital = 33333 if split else 100000
                self.assertEqual(result["capital_per_stock"], capital)
                self.assertEqual(result["total_capital"], 100000 if split else 300000)
                trades = result["trades"]
                if direction == "Both":
                    both = result
                else:
                    self.assertEqual(
                        trades, [t for t in both["trades"] if t["side"] == direction]
                    )
                    self.assertEqual(
                        result["direction_totals"], both["direction_totals"]
                    )
                self.assertEqual(
                    result["direction_totals"][direction]["count"], len(trades)
                )
                self.assertEqual(
                    result["direction_totals"][direction]["net"], result["net"]
                )
                self.assertEqual(
                    [t["exit"] for t in trades], sorted(t["exit"] for t in trades)
                )
                for m in result["members"]:
                    symbol = m["symbol"]
                    single = evaluate(
                        q.model_copy(
                            update={
                                "symbol": symbol,
                                "bucket": None,
                                "capital": capital,
                            }
                        )
                    )
                    self.assertEqual(charts[symbol], single["bars"])
                    self.assertEqual(m["net"], single["net"])
                    self.assertEqual(
                        [t for t in trades if t["symbol"] == symbol],
                        [dict(t, symbol=symbol) for t in single["trades"]],
                    )
                for field, key in [
                    ("net", "pnl"),
                    ("gross", "gross"),
                    ("charges", "charges"),
                ]:
                    self.assertEqual(
                        paise(result[field]), sum(paise(t[key]) for t in trades)
                    )
                for name, value in result["fees"].items():
                    self.assertEqual(
                        paise(value), sum(paise(t["fees"][name]) for t in trades)
                    )
                self.assertEqual(result["days"], 20)

    def test_library_and_snapshot_isolation(self):
        entry = Path(__file__).with_name("server.py").resolve()
        with TemporaryDirectory() as work, chdir(work):
            Path("dist").mkdir()
            mask = os.umask(0o077)
            try:
                s = runpy.run_path(str(entry))
            finally:
                os.umask(mask)
            db = s["db"]
            try:
                q = request()
                library = StockBucket(name=q.bucket.name, symbols=SYMBOLS)
                key = s["save_bucket"]("new", library)
                with self.assertRaises(HTTPException):
                    s["save_bucket"]("new", library)
                preview = json.loads(s["run"](q, True).body)
                self.assertFalse(s["state"]()["runs"])
                result = json.loads(s["run"](q).body)
                for item in (preview, result):
                    chart_key = uuid.UUID(item.pop("chart_key"))
                    for symbol in SYMBOLS:
                        chart = s["chart_bars"](chart_key, symbol)
                        self.assertEqual(
                            len(json.loads(gzip.decompress(chart.path.read_bytes()))),
                            1500,
                        )
                self.assertEqual(preview, result)
                s["save_bucket"](key, StockBucket(name="Different", symbols=["INFY"]))
                self.assertEqual(s["state"]()["buckets"][0]["symbols"], ["INFY"])
                s["remove_bucket"](uuid.UUID(key))
                self.assertFalse(s["state"]()["buckets"])
                runs = s["state"]()["runs"]
                self.assertEqual(len(runs), 1)
                self.assertEqual(runs[0]["config"]["bucket"]["symbols"], SYMBOLS)
                self.assertEqual(s["state"]()["strategies"][0]["name"], "Intraday BB")
                self.assertEqual(runs[0]["count"], len(result["trades"]))
                # Unavailable broker data must never produce a partial saved run.
                previous_files = set(Path("data").iterdir())
                with self.assertRaisesRegex(HTTPException, "RELIANCE"):
                    s["run"](request(source="Broker"))
                self.assertEqual(previous_files, set(Path("data").iterdir()))
                self.assertEqual(len(s["state"]()["runs"]), 1)
            finally:
                for temp in s["previews"].values():
                    temp.cleanup()
                db.close()
