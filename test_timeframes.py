import json
from pathlib import Path
from typing import get_args
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
import numpy as np
import polars as pl
from fastapi import HTTPException
from broker import Angel
from engine import (
    DAY,
    Timeframe,
    Run,
    Rules,
    aggregate,
    calculate,
    sample,
    square_off_prices,
)
from test_pine import SCRIPT


class Timeframes(TestCase):
    def config(self, interval=None, **fields):
        values = dict(
            source="Sample",
            symbol="RELIANCE",
            begin="2025-01-06",
            end="2025-01-10",
            rules=Rules(
                name="original", mode="Moving average cross", period=3, exit=3, body=0
            ),
        )
        return Run(**{**values, "interval": interval, **fields})

    def test_default_and_override(self):
        for rules in [
            dict(name="builder", timeframe=15),
            dict(name="Pine", mode="Pine Script", pine=SCRIPT, timeframe=DAY),
        ]:
            cfg = self.config(rules=rules)
            original = cfg.rules.model_dump_json()
            self.assertEqual(cfg.interval, rules["timeframe"])
            self.assertEqual(
                Run(**cfg.model_dump(exclude={"interval"})).interval, cfg.interval
            )
            changed = self.config(2, rules=cfg.rules)
            calculate(changed, sample(changed))
            self.assertEqual(changed.interval, 2)
            self.assertEqual(changed.rules.model_dump_json(), original)
            self.assertEqual(
                Run.model_validate_json(changed.model_dump_json()).interval, 2
            )
            self.assertEqual(self.config(rules=changed.rules).interval, cfg.interval)
        self.assertEqual(self.config().interval, 5)
        with self.assertRaises(ValueError):
            self.config(13)

    def test_sessions(self):
        for size in get_args(Timeframe):
            with self.subTest(interval=size):
                q = self.config(size)
                raw = sample(q)
                r = calculate(q, raw)
                json.dumps(r, allow_nan=False)
                count = (375 + size - 1) // size
                self.assertEqual((r["days"], r["gaps"], r["dropped"]), (5, 0, 0))
                self.assertEqual(len(r["bars"]), count * 5)
                self.assertEqual(sum(bar[8] for bar in r["bars"]), raw["volume"].sum())
                self.assertEqual(r["bars"][count - 1][0], "2025-01-06T15:30")
                self.assertEqual(r["bars"][count][0][:10], "2025-01-07")
                if size != DAY:
                    self.assertTrue(
                        all(t["entry"][:10] == t["exit"][:10] for t in r["trades"])
                    )
        raw = sample(self.config(1))
        self.assertTrue(aggregate(raw, 5, 1)[0].equals(sample(self.config(5))))
        self.assertTrue(aggregate(raw, DAY, 1)[0].equals(sample(self.config(DAY))))
        bars, dropped = aggregate(raw.slice(1, 374), 2, 1)
        self.assertEqual((dropped, len(bars)), (1, 187))
        self.assertEqual(bars["time"][0].strftime("%H:%M"), "09:19")
        with self.assertRaises(ValueError):
            aggregate(sample(self.config(5)), 2)

    def test_two_minute_cutoff(self):
        q = self.config(2)
        raw = sample(q)
        bars, _ = aggregate(raw, 2, 1)
        times = bars["time"].to_list()
        mins = [d.hour * 60 + d.minute for d in times]
        before = square_off_prices(raw, times, mins, 900, 2)
        self.assertEqual(before[mins.index(901)].tolist(), list(raw.row(344)[2:5]))
        # A later high/low must never leak into the 15:00 cutoff.
        changed = raw.with_columns(
            pl.when(pl.col("time").dt.strftime("%H:%M") == "15:01")
            .then(1e6)
            .otherwise(pl.col("high"))
            .alias("high")
        )
        np.testing.assert_array_equal(
            before, square_off_prices(changed, times, mins, 900, 2)
        )

    def test_daily_builder_overnight_and_exit(self):
        q = self.config(
            DAY,
            overrides={"window": [600, 610], "direction": "Long"},
            rules=Rules(
                name="daily",
                mode="Moving average cross",
                period=2,
                exit=2,
                body=0,
                stop="Off",
            ),
        )
        self.assertIsNone(q.overrides.window)
        self.assertEqual(q.overrides.direction, "Long")
        df = sample(q).with_columns(
            pl.Series("open", [100.0, 101.0, 98.0, 107.0, 108.0]),
            pl.Series("high", [120.0] * 5),
            pl.Series("low", [90.0] * 5),
            pl.Series("close", [100.0, 96.0, 106.0, 111.0, 104.0]),
        )
        t = calculate(q, df)["trades"][0]
        self.assertEqual(
            (t["entry"][:10], t["exit"][:10]), ("2025-01-09", "2025-01-10")
        )
        self.assertEqual((t["price"], t["fill"]), (107, 104))
        extended = pl.concat(
            [df, df.tail(1).with_columns(pl.col("time") + pl.duration(days=3))]
        )
        self.assertEqual(calculate(q, extended)["trades"][0]["reason"], "SMA exit")
        stop = self.config(
            DAY, rules=q.rules.model_copy(update={"stop": "Fixed %", "risk": 2})
        )
        gap = extended.with_columns(
            pl.Series("open", [100.0, 101.0, 98.0, 107.0, 99.0, 105.0]),
            pl.Series("low", [90.0, 90.0, 90.0, 106.0, 92.0, 92.0]),
        )
        t = calculate(stop, gap)["trades"][0]
        self.assertEqual((t["reason"], t["fill"]), ("Stop loss", 99))

    def test_daily_pine_orders(self):
        code = """strategy("Example")
if close > open
    strategy.entry("L",strategy.long)
if close < open
    strategy.close("L")"""
        q = self.config(DAY, rules=dict(name="Pine", mode="Pine Script", pine=code))
        df = sample(q).with_columns(
            pl.Series("open", [100.0, 101.0, 102.0, 103.0, 104.0]),
            pl.Series("close", [101.0, 102.0, 99.0, 110.0, 110.0]),
        )
        trades = calculate(q, df)["trades"]
        self.assertEqual(
            [(t["price"], t["fill"], t["reason"]) for t in trades],
            [(101, 103, "Pine close"), (104, 110, "Data end")],
        )
        self.assertEqual(trades[0]["exit"][:10], "2025-01-09")

    @patch("broker.time.sleep")
    def test_broker_sources_and_isolation(self, _):
        requests = []

        def fetch(_, body):
            if "searchscrip" in body:
                return [dict(symboltoken="1", tradingsymbol="RELIANCE-EQ")]
            requests.append(body)
            d = body["fromdate"][:10]
            t = {"ONE_DAY": "00:00", "ONE_MINUTE": "09:16", "FIVE_MINUTE": "09:15"}[
                body["interval"]
            ]
            return [[f"{d}T{t}:00+05:30", 100, 101, 99, 100, 1000]]

        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            a = Angel()
            a.call = fetch
            for size, stamp in [(5, "09:20"), (1, "09:17"), (DAY, "15:30")]:
                q = self.config(size, source="Broker", end="2025-02-10")
                a.headers = None
                with self.assertRaises(HTTPException):
                    a.history(q, root)
                a.headers = {"Authorization": "mock"}
                bars = a.history(q, root)
                self.assertEqual(bars["time"][0].strftime("%H:%M"), stamp)
                a.headers = None
                self.assertTrue(a.history(q, root).equals(bars))
                if size == 1:
                    self.assertTrue(
                        a.history(q.model_copy(update={"interval": 3}), root).equals(
                            bars
                        )
                    )
            self.assertEqual(
                [r["interval"] for r in requests],
                ["FIVE_MINUTE", "ONE_MINUTE", "ONE_MINUTE", "ONE_DAY"],
            )
            self.assertEqual(requests[1]["todate"][:10], "2025-02-04")
            self.assertEqual(requests[2]["fromdate"][:10], "2025-02-05")
