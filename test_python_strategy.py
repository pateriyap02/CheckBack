import json
from pathlib import Path
from unittest import TestCase

import numpy as np
import polars as pl
from pydantic import ValidationError

from engine import DAY, PythonRules, Run, calculate, sample
from python_strategy import read_strategy

EXAMPLE = (Path(__file__).parent / "examples" / "ema_cross.py").read_text()
PINE = """strategy("EMA crossover")
fast = ta.ema(close, 9)
slow = ta.ema(close, 21)
plot(fast)
plot(slow)
if ta.crossover(fast,slow)
    strategy.entry("L",strategy.long)
if ta.crossunder(fast,slow)
    strategy.entry("S",strategy.short)
"""


def make(code=EXAMPLE, **kwargs):
    return Run(
        **{
            "rules": {
                "name": "Python strategy",
                "mode": "Python",
                "python": code,
                "timeframe": 15,
            },
            "symbol": "INFY",
            "source": "Sample",
            "begin": "2025-01-06",
            "end": "2025-08-15",
            **kwargs,
        }
    )


class PythonStrategyTests(TestCase):
    def test_equivalent_pine_strategy_across_timeframes(self):
        for interval in (15, DAY):
            q = make(interval=interval)
            candles = sample(q)
            pine = make(
                rules={"name": "Pine", "mode": "Pine Script", "pine": PINE},
                interval=interval,
            )
            py = calculate(q, candles)
            reference = calculate(pine, candles)
            self.assertTrue(py["trades"])
            self.assertEqual(py, reference)
            json.dumps(py, allow_nan=False)
            if interval == DAY:
                self.assertTrue(
                    any(t["entry"][:10] != t["exit"][:10] for t in py["trades"])
                )

    def test_filters_and_snapshot_stay_outside_source(self):
        q = make(overrides={"window": [670, 820]}, interval=5, end="2025-02-06")
        saved = q.rules.model_dump()
        self.assertEqual(
            saved,
            {
                "name": "Python strategy",
                "mode": "Python",
                "python": EXAMPLE,
                "timeframe": 15,
            },
        )
        self.assertEqual(
            Run.model_validate_json(q.model_dump_json()).rules.model_dump(), saved
        )
        raw = sample(q)
        both = calculate(q, raw)
        for side in ("Short", "Long"):
            cfg = make(
                interval=5,
                end="2025-02-06",
                overrides={"window": [670, 820], "direction": side},
            )
            result = calculate(cfg, raw)
            self.assertTrue(result["trades"])
            self.assertEqual(
                result["trades"], [t for t in both["trades"] if t["side"] == side]
            )
            self.assertEqual(result["net"], both["direction_totals"][side]["net"])
            self.assertTrue(
                all("11:10" <= t["entry"][-5:] <= "13:40" for t in result["trades"])
            )
            self.assertEqual(cfg.rules.model_dump(), saved)

    def test_settings_exact_source_spans_and_unicode(self):
        source = "# 📈 भारत\n" + EXAMPLE.replace(
            "def strategy", "FACTOR = -0.5\ndef strategy"
        ).replace("fast_period=9", "fast_period=12")
        fields = read_strategy(source)
        self.assertEqual([f["text"] for f in fields[:4]], ["-0.5", "12", "21", "True"])
        self.assertEqual(fields[3]["options"]["False"], "Off")
        self.assertEqual(fields[4]["options"][">"], "Above")
        data = source.encode("utf-16-le")
        for f in fields:
            self.assertEqual(
                data[2 * f["start"] : 2 * f["end"]].decode("utf-16-le"), f["text"]
            )
        rules = make(source).rules
        self.assertEqual(rules._editor_fields, fields)
        self.assertNotIn("_editor_fields", rules.model_dump())

    def test_dataframe_output_and_next_open_fills(self):
        q = make(
            """import pandas as pd
def generate_signals(data: pd.DataFrame, length: int = 2) -> pd.DataFrame:
    data = data.copy()
    data["ma"] = data.close.rolling(window=length).mean()
    data["long_entry"] = data.close > data["ma"]
    data["long_exit"] = data.close < data["ma"]
    return data
""",
            interval=DAY,
            end="2025-01-10",
        )
        frame = sample(q).with_columns(
            pl.Series("close", [9.0, 10.0, 12.0, 10.0, 11.0]),
            pl.Series("open", [9.0, 11.0, 14.0, 11.0, 8.0]),
        )
        t = calculate(q, frame)["trades"]
        self.assertEqual(len(t), 1)
        self.assertEqual(
            (t[0]["price"], t[0]["fill"], t[0]["reason"]), (14, 8, "Python close")
        )

    def test_numpy_targets_and_future_changes(self):
        source = """import numpy as np
def strategy(df):
    delta = df.close.diff().fillna(0)
    return np.where(delta > 0, 1, np.where(delta < 0, -1, 0.0))
"""
        q = make(source)
        raw = (
            sample(q)
            .head(5)
            .with_columns(pl.Series("close", [9.0, 10.0, 12.0, 10.0, 10.0]))
        )
        orders, _ = read_strategy(source, raw)
        self.assertEqual(orders[0][2].tolist(), [False, True, True, False, False])
        self.assertEqual(orders[1][2].tolist(), [False, False, False, True, False])
        self.assertEqual(orders[2][2].tolist(), [True, False, False, False, True])
        future = raw.clone()
        future[4, "close"] = 1000.0
        for code in [EXAMPLE, source]:
            a, b = read_strategy(code, raw), read_strategy(code, future)
            for (_, _, x), (_, _, y) in zip(a[0], b[0]):
                np.testing.assert_array_equal(x[:4], y[:4])
            for x, y in zip(a[1], b[1]):
                np.testing.assert_array_equal(x[:4], y[:4])

    def test_rejects_unsupported_code_and_lookahead(self):
        for text in [
            "import os\n" + EXAMPLE,
            "@print\n" + EXAMPLE.split("def ", 1)[-1],
            'def strategy(df, k=open("bad")):\n    return {"long_entry": True}',
            "def strategy(df):\n    for i in range(20):\n        pass\n    return df",
            'def strategy(df):\n    df["close"]=df.open\n    return df',
            *[
                "def strategy(df):\n    return " + value
                for value in (
                    'open("bad")',
                    'eval("bad")',
                    "df.__class__",
                    'df.to_csv("anything")',
                    "df.close.shift(-1)",
                    "df.close.rolling(5, center=True).mean()",
                    "df.close.iloc[-1]",
                    "df.close > 100",
                    '{"buy": True}',
                    '{"long_entry": df.volume}',
                    '{"long_entry": True, "stop": 50}',
                    '{"long_entry": df.close.rolling(0).mean()>0}',
                    '{"long_entry": df.close.rolling(5001).mean()>0}',
                    'np.load("file")',
                    "1 ** 200",
                )
            ],
        ]:
            with (
                self.subTest(text=text),
                self.assertRaisesRegex(ValidationError, "Line "),
            ):
                PythonRules(name="Invalid", mode="Python", python=text)
        with self.assertRaisesRegex(ValueError, "overlap"):
            read_strategy(
                'def strategy(df):\n    return {"long_entry": True, "short_entry": True}',
                sample(make()).head(5),
            )

    def test_rolling_and_form_fields(self):
        source = """import pandas as pd
def strategy(df):
    upper = df.close.rolling(5).mean() + df.close.rolling(5).std(ddof=0) * 2
    return pd.DataFrame({"long_entry": (df.close > upper) & (df.volume > 10),
                         "long_exit": df.close < df.low.shift()}, index=df.index)
"""
        fields = read_strategy(source)
        self.assertEqual(
            [f["text"] for f in fields], ["5", "5", "2", ">", ">", "10", "<"]
        )
        q = make(source)
        self.assertIsInstance(calculate(q, sample(q))["trades"], list)
