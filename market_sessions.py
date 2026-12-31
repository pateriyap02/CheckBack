"""NSE cash-market continuous trading windows, in IST minutes since midnight."""

import json
from datetime import date, datetime, time, timedelta
from pathlib import Path

import polars as pl

from engine import DAY

# Offline snapshot. See README for sources and date coverage. Do not infer
# exchange closures from a stock's missing rows or the other bucket members.
_calendar = json.loads(Path(__file__).with_name("nse_calendar.json").read_text())
CLOSED = set(map(date.fromisoformat, _calendar["closed"]))
AUCTION = {
    symbol: (date.fromisoformat(group["start"]), date.fromisoformat(group["end"]))
    for group in _calendar["early_close"]
    for symbol in group["symbols"]
}
# Map pre-rename trading sessions when history is returned under the new ticker.
AUCTION["ICICILIFE"] = (AUCTION["ICICIPRULI"][0], AUCTION["ICICILIFE"][1])
WEEKEND = {date(2024, 1, 20), date(2025, 2, 1), date(2026, 2, 1)}
SPLIT = {date(2024, 3, 2), date(2024, 5, 18)}
EVENING = {date(2022, 10, 24), date(2023, 11, 12), date(2024, 11, 1)}
NORMAL = ((555, 930),)


def windows(symbol, day, daily=False):
    """Open is exclusive and close inclusive for close-labelled candles."""
    if day in CLOSED:
        return ()
    if day in EVENING:
        # Outside CheckBack's intraday window. Keep the native daily candle.
        return NORMAL if daily else ()
    if day in SPLIT:
        return NORMAL if daily else ((555, 600), (690, 750))
    muhurat = day == date(2026, 11, 8)
    if day.weekday() >= 5 and day not in WEEKEND and not muhurat:
        return ()
    if daily:
        return NORMAL
    if day == date(2025, 10, 21):
        return ((825, 885),)
    if day == date(2023, 7, 20) and symbol == "RELIANCE":
        return ((600, 930),)
    span = AUCTION.get(symbol)
    close = 915 if span and span[0] <= day <= span[1] else 930
    return ((860 if muhurat else 555, close),)


def schedule(q):
    sessions = {}
    for offset in range((q.end - q.begin).days + 1):
        day = q.begin + timedelta(days=offset)
        segments = windows(q.symbol, day, q.interval == DAY)
        if segments:
            sessions[day] = segments
    return sessions


def expected_grid(sessions, minutes):
    """Independent list of required closes, including a short final group."""
    segments = pl.DataFrame(
        [
            (datetime.combine(day, time.min), start, end)
            for day, spans in sessions.items()
            for start, end in spans
        ],
        schema=["day", "_start", "_end"],
        orient="row",
    )
    first, last = pl.col("_start"), pl.col("_end")
    # The timestamp of a daily candle is a date label, always at 15:30.
    labels = pl.int_ranges(first + minutes, last + minutes, step=minutes)
    return (
        segments.with_columns(offset=labels)
        .explode("offset")
        .select(
            (
                pl.col("day") + pl.duration(minutes=pl.min_horizontal("offset", last))
            ).alias("time"),
            "_start",
            "_end",
        )
    )
