import json
import os
import runpy
from contextlib import chdir
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from pydantic import ValidationError

from engine import DAY, BacktestSettings, PineRules, PythonRules, Rules, Run
from test_pine import SCRIPT


class ConfigIsolation(TestCase):
    def setUp(self):
        self.builder = Rules(name="BB", timeframe=15, direction="Short", body=0.3)
        self.pine = PineRules(
            name="EMA", mode="Pine Script", pine=SCRIPT, timeframe=DAY
        )
        self.python = PythonRules(
            name="Test Python",
            mode="Python",
            timeframe=DAY,
            python='def strategy(df, period=10):\n    return {"long_entry": df.close > df.close.rolling(period).mean()}',
        )
        self.settings = BacktestSettings(
            source="Sample",
            symbol="RELIANCE",
            begin="2025-01-06",
            end="2025-01-17",
            capital=250000,
            interval=5,
            zero_cost=True,
            cost=2.5,
            pricing="Zerodha intraday",
            overrides={"direction": "Long", "window": [570, 900]},
        )

    def test_rules_are_read_only_and_disjoint_from_run_fields(self):
        for strategy in (self.builder, self.pine, self.python):
            with self.subTest(strategy=strategy.name):
                self.assertTrue(
                    BacktestSettings.model_fields.keys().isdisjoint(
                        type(strategy).model_fields
                    )
                )
                with self.assertRaises(ValidationError):
                    strategy.timeframe = 30
                mixed = {**strategy.model_dump(), **self.settings.model_dump()}
                self.assertEqual(type(strategy).model_validate(mixed), strategy)
                self.assertEqual(BacktestSettings.model_validate(mixed), self.settings)

    def test_preview_save_and_later_edits_are_independent(self):
        # Exercise real persistence with a disposable database and snapshot directory.
        entry = Path(__file__).with_name("server.py").resolve()
        with TemporaryDirectory() as work, chdir(work):
            Path("dist").mkdir()
            mask = os.umask(0o077)
            try:
                server = runpy.run_path(str(entry))
            finally:
                os.umask(mask)
            db = server["db"]
            try:
                for strategy in (self.builder, self.pine, self.python):
                    with self.subTest(strategy=strategy.name):
                        key = server["save"]("new", strategy)

                        def saved(strategy_id=key):
                            return db.execute(
                                "select rules from strategies where id=?", [strategy_id]
                            ).fetchone()[0]

                        before = saved()
                        original = json.loads(before)
                        run = Run(rules=original, **self.settings.model_dump())
                        count = db.execute("select count(*) from runs").fetchone()[0]
                        preview = server["run"](run, preview=True)
                        self.assertEqual(
                            db.execute("select count(*) from runs").fetchone()[0], count
                        )
                        self.assertEqual(saved(), before)
                        result = server["run"](run)
                        self.assertEqual(preview.body, result.body)
                        self.assertEqual(saved(), before)
                        stored_id, config = db.execute(
                            "select id,config from runs order by created desc limit 1"
                        ).fetchone()
                        stored = Path("data", stored_id + ".json")
                        self.assertEqual(stored.read_bytes(), result.body)
                        self.assertEqual(
                            json.loads(config),
                            {
                                **self.settings.model_dump(mode="json"),
                                "rules": original,
                            },
                        )
                        # Restoring defaults drops only the backtest overrides.
                        settings = self.settings.model_dump(
                            exclude={"overrides", "interval"}
                        )
                        reset = Run(rules=original, **settings)
                        self.assertEqual(reset.interval, strategy.timeframe)
                        self.assertIsNone(reset.overrides.window)
                        self.assertIsNone(reset.overrides.direction)
                        self.assertEqual(reset.capital, self.settings.capital)
                        self.assertEqual(reset.zero_cost, self.settings.zero_cost)
                        self.assertEqual(saved(), before)
                        server["save"](
                            key, strategy.model_copy(update={"name": "Edited"})
                        )
                        self.assertNotEqual(saved(), before)
                        self.assertEqual(stored.read_bytes(), result.body)
                        self.assertEqual(run.rules.model_dump(), original)
            finally:
                db.close()
