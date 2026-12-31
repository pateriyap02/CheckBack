import json
import os
import runpy
from contextlib import chdir
from datetime import date, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import get_args
from unittest import TestCase
from unittest.mock import Mock, patch

import polars as pl
from fastapi import HTTPException

from broker import Angel, batch_tags, cache_prefix
from engine import DAY, Rules, Run, Timeframe, calculate, sample
from history import History
from market_sessions import expected_grid, schedule, windows


def query(begin="2026-01-05", end=None, symbol="TCS", interval=5):
    return Run(
        symbol=symbol,
        rules=Rules(name="original"),
        source="Broker",
        begin=begin,
        end=end or begin,
        interval=interval,
    )


def cache(root, q, bars, base=5):
    path = root / f"{cache_prefix(q.symbol, base)}{q.begin}_{q.end}.parquet"
    tags = batch_tags(q.symbol, base, q.begin, q.end)
    bars.write_parquet(path, metadata={**tags, "checkback.rows": str(len(bars))})
    return path


def response(bars, minutes):
    return [
        [(t - timedelta(minutes=minutes)).isoformat(), *values]
        for t, *values in bars.iter_rows()
    ]


class VerifiedHistory(TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.broker = Angel()
        self.report = {}

    def load(self, q):
        return History(q, self.root, self.broker).load(self.report)

    def test_scheduled_closes_depend_on_instrument_and_date(self):
        early = ((555, 915),)
        regular = ((555, 930),)
        for day, sym, expected in [
            ("2026-07-31", "TCS", regular),
            ("2026-08-03", "TCS", early),
            ("2026-12-04", "TCS", early),
            ("2026-12-07", "TCS", regular),
            ("2026-11-24", "TCS", ()),
            ("2026-11-08", "TCS", ((860, 915),)),
            ("2026-11-08", "BAGMANE", ((860, 930),)),
            ("2026-10-27", "KARURVYSYA", regular),
            ("2026-10-28", "KARURVYSYA", early),
            ("2026-11-25", "IEX", regular),
            ("2026-11-23", "IEX", early),
            ("2023-07-20", "RELIANCE", ((600, 930),)),
            ("2023-07-20", "TCS", regular),
            ("2026-02-01", "TCS", regular),
        ]:
            self.assertEqual(
                windows(sym, date.fromisoformat(day)), expected, (day, sym)
            )

    def test_auction_is_separate_and_not_a_gap(self):
        q = query("2026-12-04", "2026-12-07")
        raw = sample(q)
        bars = pl.concat([raw.head(72), raw.slice(74)])
        cache(self.root, q, bars)
        verified = self.load(q)
        self.assertEqual(len(verified), 147)
        self.assertEqual(self.report["outside_session"], 1)
        self.assertEqual(self.report["auction_sessions"], 1)
        self.assertEqual(
            verified["volume"].sum(), raw["volume"].sum() - raw["volume"][72:75].sum()
        )
        for i in get_args(Timeframe):
            if i == DAY:
                continue
            cfg = q.model_copy(update={"interval": i})
            if i < 5:
                cache(self.root, cfg, sample(cfg), 1)
            source = self.load(cfg)
            expected = expected_grid(schedule(cfg), i)["time"]
            result = calculate(cfg, source, expected)
            self.assertEqual(
                (result["days"], result["gaps"], result["dropped"]), (2, 0, 0)
            )
            self.assertEqual(
                result["bars"][(360 + i - 1) // i - 1][0], "2026-12-04T15:15"
            )
            self.assertEqual(result["bars"][-1][0], "2026-12-07T15:30")
            self.assertEqual(sum(b[8] for b in result["bars"]), source["volume"].sum())
        for sym in ["BAGMANE", "TCS"]:
            day = "2026-12-04" if sym == "BAGMANE" else "2026-12-07"
            other = query(day, symbol=sym)
            with (
                TemporaryDirectory() as isolate,
                self.assertRaisesRegex(HTTPException, "15:20"),
            ):
                cache(Path(isolate), other, sample(other).head(72))
                History(other, Path(isolate), self.broker).load({})

    def test_preopen_and_planned_midday_break(self):
        q = query("2024-03-02", interval=60)
        raw = sample(query()).with_columns(
            time=pl.col("time") - pl.duration(days=(query().begin - q.begin).days)
        )
        cache(self.root, q, raw)
        source = self.load(q)
        self.assertEqual(len(source), 21)
        out = calculate(q, source, expected_grid(schedule(q), 60)["time"])
        self.assertEqual((out["days"], out["gaps"], out["dropped"]), (1, 0, 0))
        self.assertEqual(
            [bar[0] for bar in out["bars"]], ["2024-03-02T10:00", "2024-03-02T12:30"]
        )
        self.assertEqual(out["bars"][1][1], raw["open"][27])
        with self.assertRaisesRegex(ValueError, "selected timeframe"):
            calculate(q, source, expected_grid(schedule(q), 60)["time"].head(1))

    def test_missing_boundary_or_internal_bar_and_bad_volume_fail(self):
        q = query()
        raw = sample(q)
        for i in (0, 21, 74):
            for remove in [True, False]:
                bad = raw.clone()
                if remove:
                    bad = bad.filter(pl.col("time") != raw["time"][i])
                else:
                    bad[i, "volume"] = -1
                cache(self.root, q, bad)
                with self.assertRaisesRegex(
                    HTTPException, raw["time"][i].strftime("%H:%M")
                ):
                    self.load(q)

    def test_overlapping_cache_uses_entire_complete_day(self):
        q = query()
        older = query(end="2026-01-06")
        full = sample(older)
        path = cache(self.root, older, full)
        os.utime(path, (1, 1))
        recent = sample(q).slice(2).with_columns(volume=pl.lit(1))
        cache(self.root, q, recent)
        source = self.load(older)
        self.assertEqual(source["volume"].sum(), full["volume"].sum())
        self.assertEqual(self.report["recovered_sessions"], 1)
        self.assertEqual(self.report["cached"], 150)

    @patch("broker.time.sleep")
    def test_whole_day_absent_from_tagged_batch_is_fetched_once(self, _):
        q = query(end="2026-01-11")
        raw = sample(q)
        cache(self.root, q, pl.concat([raw.head(75), raw.slice(150)]))
        with self.assertRaisesRegex(HTTPException, "75 of 375.*2026-01-06 09:20"):
            self.load(q)
        self.broker.headers = {"mock": "test"}
        self.broker.call = Mock(
            side_effect=[
                [{"tradingsymbol": "TCS-EQ", "symboltoken": 1}],
                response(raw.slice(75, 75), 5),
            ]
        )
        actual = self.load(q)
        req = self.broker.call.call_args.args[1]
        self.assertEqual(
            (req["fromdate"], req["todate"]), ("2026-01-06 09:15", "2026-01-06 15:29")
        )
        self.assertEqual((self.report["cached"], self.report["downloaded"]), (300, 75))
        self.broker.headers = None
        self.assertTrue(self.load(q).equals(actual))
        self.assertEqual(self.report["cached"], 375)

    @patch("broker.time.sleep")
    def test_finer_fallback_requires_every_constituent(self, _):
        q = query()
        self.broker.headers = {"mock": "test"}
        lookup = [{"tradingsymbol": "TCS-EQ", "symboltoken": 1}]
        raw = sample(q)
        minutes = sample(query(interval=1))
        self.broker.call = Mock(
            side_effect=[
                lookup,
                response(raw.slice(1), 5),
                lookup,
                response(minutes.slice(1), 1),
            ]
        )
        with self.assertRaisesRegex(HTTPException, "09:20"):
            self.load(q)
        self.assertEqual(self.broker.call.call_args.args[1]["interval"], "ONE_MINUTE")
        self.broker.call = Mock(
            side_effect=[
                lookup,
                response(raw.slice(1), 5),
                lookup,
                response(minutes, 1),
            ]
        )
        actual = self.load(q)
        self.assertEqual(self.report["from_minutes"], 75)
        self.assertTrue(actual.select(raw.columns).equals(raw))
        self.broker.headers = None
        self.assertTrue(self.load(q).equals(actual))
        self.assertEqual(self.report["downloaded"], 0)

    def test_daily_closures_and_native_daily_only(self):
        daily = query("2026-11-23", "2026-11-25", interval=DAY)
        raw = sample(daily)
        cache(self.root, daily, raw.head(1), DAY)
        cache(self.root, daily, sample(daily.model_copy(update={"interval": 5})))
        with self.assertRaisesRegex(HTTPException, "2026-11-25 15:30"):
            self.load(daily)
        cache(self.root, daily, raw, DAY)
        source = self.load(daily)
        self.assertEqual(len(source), 2)
        self.assertEqual(self.report["exchange_holidays"], ["2026-11-24"])
        self.assertEqual(source["close"].to_list(), [raw["close"][0], raw["close"][-1]])
        self.assertFalse(schedule(query("2024-11-01")))
        self.assertTrue(schedule(query("2024-11-01", interval=DAY)))

    def test_bucket_failure_discards_preceding_chart_and_never_saves(self):
        entry = Path(__file__).with_name("server.py").resolve()
        with chdir(self.root):
            Path("dist").mkdir()
            mask = os.umask(0o077)
            try:
                app = runpy.run_path(str(entry))
            finally:
                os.umask(mask)
            self.addCleanup(app["db"].close)
            q = query()
            bucket = q.model_copy(update={"symbol": ""}).model_dump()
            bucket["bucket"] = {"name": "Test", "symbols": ["TCS", "INFY"]}
            run = Run(**bucket)
            infy = query(symbol="INFY")
            cache(Path("data"), q, sample(q))
            cache(Path("data"), infy, sample(infy).head(74))
            before = set(Path("data").iterdir())
            stream = list(map(json.loads, app["stream_bucket"](run, False)))
            self.assertEqual([e["symbol"] for e in stream[:-1]], ["TCS", "INFY"])
            self.assertRegex(stream[-1]["detail"], "INFY.*15:30 IST.*No partial result")
            self.assertEqual(before, set(Path("data").iterdir()))
            self.assertFalse(app["state"]()["runs"])
            cache(Path("data"), infy, sample(infy))
            out = json.loads(app["run"](run).body)
            self.assertEqual(out["candles"], 150)
            self.assertTrue(all(m["coverage"]["verified"] for m in out["members"]))
            self.assertEqual(len(app["state"]()["runs"]), 1)
