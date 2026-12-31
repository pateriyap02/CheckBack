"""Strict, whole-session candle selection used by all broker backtests."""

from itertools import groupby

import polars as pl
from fastapi import HTTPException

from broker import SOURCES, cache_files, read_batch
from engine import DAY, aggregate, source_interval
from market_sessions import CLOSED, EVENING, expected_grid, schedule

_session = pl.col("time").dt.date().alias("session")


def pending_ranges(sessions, needed):
    # Bridge exchange holidays, but never re-request a completed trading day.
    for missing, group in groupby(sessions, key=needed.__contains__):
        if missing:
            days = list(group)
            yield days[0], days[-1]


class History:
    def __init__(self, q, root, broker):
        self.q, self.root, self.broker = q, root, broker
        self.base = source_interval(q.interval)
        self.sessions = schedule(q)
        if not self.sessions:
            raise HTTPException(
                422,
                f"No applicable NSE sessions for {q.symbol} from {q.begin} to {q.end}.",
            )
        self.grid = expected_grid(self.sessions, self.base)
        # Keep the best diagnostic for each missing day. Never splice two
        # partial sessions together, even when their missing slots differ.
        self.needed = {
            day: (count, stamp)
            for day, count, stamp in self.grid.group_by(_session)
            .agg(pl.len(), pl.col("time").min())
            .iter_rows()
        }
        self.parts = []
        self.stats = {
            "cached": 0,
            "downloaded": 0,
            "rejected_files": 0,
            "excluded_volume": 0,
            "outside_session": 0,
            "from_minutes": 0,
            "recovered_sessions": 0,
        }
        self.partial = set()

    def accept(self, frame, minutes, origin, excluded):
        if not len(frame) or not self.needed:
            return
        lo, hi = frame["time"][0].date(), frame["time"][-1].date()
        candidates = [d for d in self.needed if lo <= d <= hi]
        if not candidates:
            return
        wanted = _session.is_in(candidates)
        rows = frame.filter(wanted)
        grid = self.grid.filter(wanted)
        if minutes != self.base:
            # Only derive five-minute bars from all five genuine one-minute
            # constituents. No interpolation, splitting or synthetic volume.
            fine = expected_grid({d: self.sessions[d] for d in candidates}, minutes)
            aligned = rows.join(fine, on="time", how="inner")
            bars, _ = aggregate(aligned.sort("time"), self.base, minutes)
        else:
            aligned = rows.join(grid, on="time", how="inner")
            bars = aligned
        holes = grid.join(bars, on="time", how="anti")
        complete = set(candidates)
        for day, count, stamp in (
            holes.group_by(_session).agg(pl.len(), pl.col("time").min()).iter_rows()
        ):
            complete.remove(day)
            if count < self.needed[day][0]:
                self.needed[day] = count, stamp
        self.partial.update(set(candidates) - complete)
        if not complete:
            return
        good = _session.is_in(list(complete))
        part = bars.filter(good)
        self.parts.append(part)
        self.stats[origin] += len(part)
        self.stats["recovered_sessions"] += len(complete & self.partial)
        self.stats["outside_session"] += len(rows.filter(good)) - len(
            aligned.filter(good)
        )
        self.stats["excluded_volume"] += sum(d in complete for d in excluded)
        if minutes != self.base:
            self.stats["from_minutes"] += len(part)
        for day in complete:
            del self.needed[day]

    def cached(self, minutes):
        if self.root is None or not self.needed:
            return
        for start, end, path in cache_files(
            self.root, self.q.symbol, minutes, min(self.needed), max(self.needed)
        ):
            if not self.needed:
                break
            if not any(start <= d <= end for d in self.needed):
                continue
            try:
                frame, invalid, _ = read_batch(path, self.q.symbol, minutes, start, end)
            except (OSError, ValueError, TypeError, pl.exceptions.PolarsError):
                self.stats["rejected_files"] += 1
                continue
            self.accept(frame, minutes, "cached", invalid)

    def fetch(self, minutes, days):
        pending = list(pending_ranges(self.sessions, days))
        if not pending:
            return
        frames, invalid = [], []
        self.broker.download(
            self.q.symbol, pending, frames, self.root, minutes, invalid
        )
        for frame in frames:
            self.accept(frame, minutes, "downloaded", invalid)

    def load(self, report):
        self.cached(self.base)
        if self.base == 5:
            self.cached(1)
        if self.needed and self.broker.headers:
            self.fetch(self.base, self.needed)
            # A batch may have silently omitted a trading day, the first or
            # last bar, or part of a session. Retry only the affected dates.
            # Retry one broker window at a time, stopping at the first
            # unresolved window rather than downloading years before listing.
            fallback = 1 if self.base == 5 else self.base
            self.partial.update(self.needed)
            while self.needed:
                first = min(self.needed)
                days = {
                    d for d in self.needed if (d - first).days < SOURCES[fallback][1]
                }
                self.fetch(fallback, days)
                if days.intersection(self.needed):
                    break
        if self.needed:
            day = min(self.needed)
            _, first = self.needed[day]
            label = "daily" if self.base == DAY else f"{self.base}-minute"
            action = (
                "Connect Angel One to fetch the missing data."
                if not self.broker.headers
                else "Angel One did not supply complete sessions. Check the listing date, try a different range or retry later."
            )
            missing_count = sum(count for count, _ in self.needed.values())
            raise HTTPException(
                401 if not self.broker.headers else 422,
                f"{self.q.symbol} is missing {missing_count:,} of {len(self.grid):,} {label} candles across "
                f"{len(self.needed)} {'session' if len(self.needed) == 1 else 'sessions'}. First missing close {first:%Y-%m-%d %H:%M} IST. {action}",
            )
        source = pl.concat(self.parts).sort("time")
        if not source["time"].equals(self.grid["time"]):
            raise HTTPException(
                422, f"{self.q.symbol} source candles do not match the NSE schedule."
            )
        report.update(
            **self.stats,
            expected_rows=len(self.grid),
            exchange_holidays=sorted(
                str(d) for d in CLOSED if self.q.begin <= d <= self.q.end
            ),
            evening_only=sorted(
                str(d)
                for d in EVENING
                if self.q.begin <= d <= self.q.end and self.base != DAY
            ),
            auction_sessions=sum(
                spans[-1][1] == 915 for spans in self.sessions.values()
            ),
            special_opens={
                str(d): [start for start, _ in spans]
                for d, spans in self.sessions.items()
                if len(spans) > 1 or spans[0][0] != 555
            },
        )
        return source
