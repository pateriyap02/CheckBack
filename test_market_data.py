from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch

import polars as pl
from fastapi import HTTPException

from broker import Angel, batch_tags, parse_batch
from engine import Rules, Run, calculate


class CandleTests(TestCase):
    def setUp(self):
        self.q = Run(
            source="Broker",
            symbol="TCS",
            begin="2026-01-05",
            end="2026-01-06",
            rules=Rules(name="test", timeframe=15, direction="Long"),
            overrides={"window": [590, 835], "direction": "Short"},
        )
        self.broker = Angel()
        self.broker.headers = {"Authorization": "dummy"}
        self.symbol = {
            "exchange": "NSE",
            "tradingsymbol": "TCS-EQ",
            "symboltoken": "123",
        }
        self.rows = [
            ["2026-01-05T09:15:00+05:30", 100, 110, 97, 107, 10],
            ["2026-01-05T03:50:00Z", 107, 110, 106, 109, 30],
            ["2026-01-05T09:25:00+05:30", 109, 112, 102, 111, 20],
            ["2026-01-06T09:15:00+05:30", 120, 121, 115, 118, 12],
        ]

    @patch("broker.time.sleep")
    def test_source_series_aggregation_dates_and_filters(self, _):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            wrong = {**self.symbol, "exchange": "BSE", "symboltoken": "wrong"}
            self.broker.call = Mock(
                side_effect=[[wrong, self.symbol], self.rows[::-1] + self.rows[:1]]
            )
            details = {}
            raw = self.broker.history(self.q, root, details)
            request = self.broker.call.call_args.args[1]
            self.assertEqual(
                request,
                {
                    "exchange": "NSE",
                    "symboltoken": "123",
                    "interval": "FIVE_MINUTE",
                    "fromdate": "2026-01-05 09:15",
                    "todate": "2026-01-06 15:29",
                },
            )
            self.assertEqual(details["downloaded"], 4)
            self.assertEqual(details["cached"], 0)
            out = calculate(self.q, raw)
            self.assertEqual(
                out["bars"][0][:5], ("2026-01-05T09:30", 100, 112, 97, 111)
            )
            self.assertEqual(out["bars"][0][8], 60)
            self.assertEqual(out["dropped"], 1)
            self.assertEqual(self.q.rules.direction, "Long")
            self.broker.headers = None
            small = self.q.model_copy(update={"end": self.q.begin})
            self.assertTrue(
                self.broker.history(small, root, details).equals(raw.head(3))
            )
            self.assertEqual(details["cached"], 3)
            self.assertEqual(details["downloaded"], 0)
            for fields in [{"symbol": "INFY"}, {"interval": 1}, {"interval": 1440}]:
                with self.assertRaises(HTTPException):
                    self.broker.history(small.model_copy(update=fields), root)

    @patch("broker.time.sleep")
    def test_cache_conflict_is_refetched_and_bad_volume_reported(self, _):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            path = root / "angel_TCS_2026-01-05_2026-01-06.parquet"
            raw = parse_batch(self.rows, self.q.begin, self.q.end)
            tags = batch_tags("INFY", 5, self.q.begin, self.q.end)
            tags["checkback.rows"] = "4"
            raw.write_parquet(path, metadata=tags)
            rows = [*self.rows, ["2026-01-06T09:20:00+05:30", 116, 119, 110, 114, -10]]
            self.broker.call = Mock(side_effect=[[self.symbol], rows])
            report = {}
            actual = self.broker.history(self.q, root, report)
            self.assertTrue(actual.equals(raw))
            self.assertEqual(report["rejected_files"], 1)
            self.assertEqual(report["excluded_volume"], 1)
            self.assertEqual(report["downloaded"], 4)
            self.assertEqual(
                pl.read_parquet_metadata(path)["checkback.instrument"], "NSE:TCS-EQ"
            )
            self.broker.headers = None
            self.broker.history(self.q, root, report)
            self.assertEqual(report["excluded_volume"], 1)
            self.assertEqual(report["cached"], 4)
            raw.with_columns(pl.lit(-1.0).alias("low")).write_parquet(path)
            with self.assertRaisesRegex(HTTPException, "Unusable cache"):
                self.broker.history(self.q, root)

    @patch("broker.time.sleep")
    def test_ambiguous_token_or_conflicting_duplicate_fails(self, _):
        for attempts in [1, 2]:
            self.broker.call = Mock(
                side_effect=[[self.symbol, {**self.symbol, "symboltoken": "999"}]]
                if attempts == 1
                else [[self.symbol], self.rows + [[*self.rows[0][:-1], 999]]]
            )
            with self.assertRaises(HTTPException):
                self.broker.history(self.q)
            self.assertEqual(self.broker.call.call_count, attempts)

    @patch("broker.time.sleep")
    def test_early_empty_batch_does_not_hide_new_listing(self, _):
        q = self.q.model_copy(update={"begin": date(2025, 10, 8)})
        self.broker.call = Mock(side_effect=[[self.symbol], [], self.rows])
        df = self.broker.history(q)
        self.assertEqual(df["time"][0].date(), self.q.end)
