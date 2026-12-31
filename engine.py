import itertools
from datetime import date, datetime, timedelta
from typing import Literal
from zoneinfo import ZoneInfo

import numpy as np
import polars as pl
from numba import njit
from pydantic import BaseModel, Field, PrivateAttr, model_validator

from fees import CAPPED, FLAT, LEGACY, Charges
from universe import STOCKS

IST = ZoneInfo("Asia/Kolkata")
STEP = timedelta(minutes=5)
COLS = ["time", "open", "high", "low", "close", "volume"]
DAY = 1440
Timeframe = Literal[1, 2, 3, 5, 10, 15, 20, 30, 45, 60, 75, 90, 120, 180, 240, 1440]


def source_interval(interval):
    """Only group smaller candles. Never split broker candles."""
    if interval == DAY:
        return DAY
    return 5 if interval % 5 == 0 else 1


class StrategyDefaults(BaseModel, frozen=True):
    """A saved strategy and its defaults are read-only during execution."""

    # Omitting the legacy default keeps old saved rule records unchanged.
    timeframe: Timeframe = Field(5, exclude_if=lambda v: v == 5)


class Rules(StrategyDefaults):
    name: str = Field(min_length=1, max_length=70, pattern=r"\S")
    mode: Literal["Bollinger breakout", "Moving average cross", "Channel breakout"] = (
        "Bollinger breakout"
    )
    direction: Literal["Both", "Long", "Short"] = "Both"
    period: int = Field(20, ge=2, le=300)
    deviations: float = Field(2, gt=0, le=10)
    body: float = Field(2 / 3, ge=0, le=1)
    exit: int = Field(50, ge=2, le=300)
    stop: Literal["Signal candle", "Fill candle", "Fixed %", "Off"] = "Signal candle"
    risk: float = Field(1, gt=0, lt=100)
    start: int = Field(660, ge=555, lt=910, multiple_of=5)
    last: int = Field(840, ge=560, lt=915, multiple_of=5)
    flat: int = Field(900, ge=565, le=915, multiple_of=5)

    @model_validator(mode="after")
    def times(self):
        if not self.start < self.last < self.flat:
            raise ValueError("Check entry and square-off times")
        return self


class PineRules(StrategyDefaults):
    name: str = Field(min_length=1, max_length=70, pattern=r"\S")
    mode: Literal["Pine Script"]
    pine: str = Field(min_length=1, max_length=24000)

    @model_validator(mode="after")
    def validate_source(self):
        from pine import signals

        signals(self.pine, pl.DataFrame({k: [1.0, 2.0, 3.0] for k in COLS[1:]}))
        return self


class PythonRules(StrategyDefaults):
    name: str = Field(min_length=1, max_length=70, pattern=r"\S")
    mode: Literal["Python"]
    python: str = Field(min_length=1, max_length=24000)
    _editor_fields: list[dict] = PrivateAttr()

    @model_validator(mode="after")
    def validate_source(self):
        from python_strategy import read_strategy

        self._editor_fields = read_strategy(self.python)
        return self


Strategy = Rules | PineRules | PythonRules


class Overrides(BaseModel):
    direction: Literal["Long", "Short", "Both"] | None = None
    window: tuple[int, int] | None = None

    @model_validator(mode="after")
    def validate_window(self):
        if self.window is not None:
            start, end = self.window
            if not (555 <= start <= end <= 930):
                raise ValueError("Use an inclusive window between 09:15 and 15:30 IST")
        return self


class StockBucket(BaseModel):
    name: str = Field(min_length=1, max_length=60, pattern=r"\S")
    symbols: list[str] = Field(min_length=1, max_length=len(STOCKS))

    @model_validator(mode="after")
    def members(self):
        self.name = self.name.strip()
        if len(set(self.symbols)) != len(self.symbols):
            raise ValueError("Choose each stock only once.")
        if any(symbol not in STOCKS for symbol in self.symbols):
            raise ValueError("Choose stocks from Nifty Total Market.")
        return self


class BucketSettings(StockBucket):
    allocation: Literal["per_stock", "split"] = "per_stock"


class BacktestSettings(BaseModel):
    """Run inputs only. Keep strategy defaults out of these fields."""

    overrides: Overrides = Field(default_factory=Overrides)
    interval: Timeframe | None = None
    zero_cost: bool = False
    symbol: str = Field("", exclude_if=lambda v: not v)
    bucket: BucketSettings | None = Field(None, exclude_if=lambda v: v is None)
    source: Literal["Sample", "Broker"]
    begin: date
    end: date
    capital: int = Field(100000, ge=1, le=10**10)
    pricing: Literal[FLAT, CAPPED, LEGACY] = FLAT
    cost: float = Field(0, ge=0, le=1000)

    @model_validator(mode="after")
    def dates(self):
        if bool(self.symbol) == bool(self.bucket):
            raise ValueError("Choose either one stock or a stock bucket.")
        if (
            self.bucket
            and self.bucket.allocation == "split"
            and self.capital < len(self.bucket.symbols)
        ):
            raise ValueError("Allow at least one rupee per stock in the bucket.")
        if self.begin > self.end or self.end >= datetime.now(IST).date():
            raise ValueError("Select an ordered range ending yesterday or earlier")
        try:
            limit = self.begin.replace(year=self.begin.year + 5)
        except ValueError:  # Leap day has no anniversary in the target year.
            limit = self.begin.replace(year=self.begin.year + 5, day=28)
        if self.end > limit:
            raise ValueError("Select up to 5 years of historical data")
        return self


class Run(BacktestSettings):
    """Combine a strategy snapshot with independent settings for a single run."""

    rules: Strategy

    @model_validator(mode="after")
    def resolve_interval(self):
        if self.interval is None:
            self.interval = self.rules.timeframe
        if self.interval == DAY and self.overrides.window is not None:
            self.overrides = self.overrides.model_copy(update={"window": None})
        return self


def sample(q):
    rows = []
    seed = sum(map(ord, q.symbol))
    price = 1200 + seed % 500
    for i in range((q.end - q.begin).days + 1):
        d = q.begin + timedelta(days=i)
        if d.weekday() > 4:
            continue
        rng = np.random.default_rng(seed * 1000000 + d.toordinal())
        price += rng.normal(0, 4)
        for j in range(75):
            t = datetime.combine(d, datetime.min.time()) + STEP * (112 + j)
            o = price
            price = round(o + rng.normal(0, 1.7) + 0.5 * np.sin(j / 7 + i), 2)
            rows.append(
                (
                    t,
                    o,
                    round(max(o, price) + rng.exponential(0.65), 2),
                    round(min(o, price) - rng.exponential(0.65), 2),
                    price,
                    int(rng.integers(1000, 90000)),
                )
            )
    frame = pl.DataFrame(rows, schema=COLS, orient="row")
    if not rows:
        return frame
    if q.interval == DAY:
        return aggregate(frame, DAY)[0]
    if source_interval(q.interval) == 1:
        # Subdivide synthetic bars only. Keep the exact sample OHLCV at 5 min.
        rng = np.random.default_rng(seed)
        total = len(frame)
        o, h, l, c, v = [frame[k].to_numpy() for k in COLS[1:]]
        inner = rng.uniform(size=(total, 4)) * (h - l)[:, None] + l[:, None]
        starts = np.column_stack((o, inner))
        closes = np.column_stack((inner, c))
        highs, lows = np.maximum(starts, closes), np.minimum(starts, closes)
        highs[np.arange(total), rng.integers(5, size=total)] = h
        lows[np.arange(total), rng.integers(5, size=total)] = l
        volumes = v[:, None] // 5 + (np.arange(5) < v[:, None] % 5)
        times = frame["time"].to_numpy()[:, None] - np.arange(
            4, -1, -1
        ) * np.timedelta64(1, "m")
        return pl.DataFrame(
            {
                k: arr.ravel()
                for k, arr in zip(COLS, (times, starts, highs, lows, closes, volumes))
            }
        )
    return frame


@njit(cache=True)
def simulate(
    a,
    first,
    last,
    flat,
    stop,
    risk,
    capital,
    fee,
    interval=5,
    earliest=0,
    cutoff=None,
    daily=False,
    session_close=None,
):
    trades = []
    side = 0
    entry = 0
    qty = 0
    level = 0.0
    for i in range(len(a)):
        o, h, l, c, m, signal, avg, dayend = a[i]
        if side:
            # A timed exit can precede the larger candle close. Use only
            # the portion of this candle observed up to the scheduled exit.
            if cutoff is not None and a[entry, 4] <= flat and cutoff[i, 0] > 0:
                h, l, c = cutoff[i]
            reason = -1
            fill = c
            if (
                stop != 3
                and (stop != 1 or i > entry)
                and (l <= level if side == 1 else h >= level)
            ):
                fill = min(o, level) if side == 1 else max(o, level)
                reason = 0
            elif not daily and m >= flat and (a[entry, 4] <= flat or m >= 930):
                reason = 2
            elif dayend:
                reason = 3
            elif (c - avg) * side < 0:
                reason = 1
            if reason >= 0:
                p = a[entry, 0]
                net = ((fill - p) * side - (p + fill) * fee) * qty
                trades.append((entry, i, side, p, fill, qty, net, reason))
                side = 0
        if (
            not side
            and signal
            and not dayend
            and (
                daily
                or (
                    m > first
                    and earliest <= a[i + 1, 4] <= last
                    and a[i + 1, 4]
                    == min(
                        m + interval,
                        session_close[i] if session_close is not None else 930,
                    )
                )
            )
        ):
            entry = i + 1
            p = a[entry, 0]
            qty = int(capital / p)
            if qty <= 0:
                continue
            side = int(signal)
            level = a[i, 2 if side == 1 else 1]
            if stop == 2:
                level = p * (1 - side * risk / 100)
            if stop == 1:
                level = a[entry, 2 if side == 1 else 1]
                # Only know this candle's extreme after it closes.
                continue
    return trades


def aggregate(df, interval, base=5):
    """Group close-labelled bars within a continuous trading segment."""
    if interval == base:
        return df, 0
    if interval % base:
        raise ValueError("This timeframe needs finer source candles.")
    dt = pl.col("time").dt
    minute = dt.hour().cast(pl.Int32) * 60 + dt.minute()
    bounds = ["_start", "_end"] if "_start" in df.columns else []
    opening, closing = (pl.col("_start"), pl.col("_end")) if bounds else (555, 930)
    start = opening + ((minute - opening - 1) // interval) * interval
    end = pl.min_horizontal(start + interval, closing)
    grouped = (
        df.with_columns(
            label=dt.truncate("1d") + pl.duration(minutes=end),
            required=(end - start) // base,
        )
        .group_by("label", maintain_order=True)
        .agg(
            pl.col("open").first(),
            pl.col("high").max(),
            pl.col("low").min(),
            pl.col("close").last(),
            pl.col("volume").sum(),
            pl.len().alias("count"),
            pl.col("required").first(),
            *(pl.col(name).first() for name in bounds),
        )
    )
    complete = grouped.filter(pl.col("count") == pl.col("required"))
    return complete.rename({"label": "time"}).select(COLS + bounds), len(grouped) - len(
        complete
    )


def square_off_prices(raw, t, minutes, flat, interval, bounds=None):
    base = source_interval(interval)
    if (
        interval == DAY
        or interval == base
        or (bounds is None and (flat - 555) % interval == 0)
    ):
        return None
    cutoff = np.zeros((len(t), 3))
    lookup = {stamp: i for i, stamp in enumerate(raw["time"].to_list())}
    for i, m in enumerate(minutes):
        if m <= flat:
            continue
        opening, closing = bounds[i] if bounds is not None else (555, 930)
        start = opening + ((flat - opening) // interval) * interval
        if start < opening or start == flat or m != min(start + interval, closing):
            continue
        end = lookup[t[i]] + 1 - (m - flat) // base
        window = raw.slice(end - (flat - start) // base, (flat - start) // base)
        cutoff[i] = window["high"].max(), window["low"].min(), window["close"][-1]
    return cutoff


def calculate(q, df, expected_closes=None):
    r = q.rules
    daily = q.interval == DAY
    base = source_interval(q.interval)
    raw = df
    stamps_raw = pl.col("time")
    same_segment = (
        pl.col("_start").diff() == 0 if "_start" in raw.columns else pl.lit(True)
    )
    gaps = raw.select(
        (
            (stamps_raw.diff() != pl.duration(minutes=base))
            & (stamps_raw.dt.date() == stamps_raw.dt.date().shift(1))
            & same_segment
        ).sum()
    ).item()
    df, dropped = aggregate(raw, q.interval, base)
    if expected_closes is not None and (
        dropped or gaps or not df["time"].equals(expected_closes)
    ):
        raise ValueError(
            f"{q.symbol} candles do not match the selected timeframe and NSE schedule."
        )
    if not len(df):
        raise ValueError(
            "No complete candles for this interval. Try a longer date range."
        )
    t = df["time"].to_list()
    o, h, l, c = [df[k].to_numpy().astype(float) for k in COLS[1:5]]
    # Daily entries fill at the next session's open and can stay open across
    # days. Only the end of the selected dataset forces liquidation.
    ends = (
        [False] * (len(t) - 1)
        if daily
        else [x.date() != y.date() for x, y in itertools.pairwise(t)]
    ) + [True]
    filters = q.overrides
    # A direction button selects rows from the same Both run. It must not
    # change position availability, reversal exits or daily fee allocation.
    selected = filters.direction
    if isinstance(r, (PineRules, PythonRules)):
        from pine import signals, simulate_orders
        from python_strategy import read_strategy

        orders, plots = (
            read_strategy(r.python, df)
            if isinstance(r, PythonRules)
            else signals(r.pine, df)
        )
        result, (upper, lower, avg) = simulate_orders(
            orders,
            plots,
            df,
            q.capital,
            ends,
            filters.model_copy(update={"direction": None}),
            daily=daily,
        )
    else:
        close = df["close"]
        mid = close.rolling_mean(r.period).to_numpy()
        sd = close.rolling_std(r.period, ddof=0).to_numpy() * r.deviations
        upper, lower = mid + sd, mid - sd
        avg = close.rolling_mean(r.exit).to_numpy()
        if r.mode == "Channel breakout":
            upper = df["high"].shift(1).rolling_max(r.period).to_numpy()
            lower = df["low"].shift(1).rolling_min(r.period).to_numpy()
        up, down = c > upper, c < lower
        if r.mode == "Moving average cross":
            upper = lower = mid
            up = (c > mid) & np.r_[False, c[:-1] <= mid[:-1]]
            down = (c < mid) & np.r_[False, c[:-1] >= mid[:-1]]
        valid = (h > l) & (abs(c - o) + 1e-9 >= r.body * (h - l)) & np.isfinite(avg)
        direction = r.direction if selected is None else "Both"
        # Native rules test signal close strictly after start. Override bounds
        # apply inclusively to the next actual candle label, including the short final bar.
        first, last, earliest = r.start, r.last, 0
        if filters.window is not None:
            earliest, last = filters.window
            first = -1
        sig = valid * (
            (up & (direction != "Short")).astype(int)
            - (down & (direction != "Long")).astype(int)
        )
        mins = [x.hour * 60 + x.minute for x in t]
        a = np.column_stack((o, h, l, c, mins, sig, avg, ends))
        bounds = (
            df.select("_start", "_end").to_numpy() if "_start" in df.columns else None
        )
        cutoff = square_off_prices(raw, t, mins, r.flat, q.interval, bounds)
        result = simulate(
            a,
            first,
            last,
            r.flat,
            ["Signal candle", "Fill candle", "Fixed %", "Off"].index(r.stop),
            r.risk,
            q.capital,
            0.0,
            q.interval,
            earliest,
            cutoff,
            daily,
            bounds[:, 1] if bounds is not None else None,
        )
    trades = []
    sides = {
        side: {"count": 0, "gross": 0, "charges": 0, "net": 0}
        for side in ("Long", "Short")
    }
    ledger = Charges(LEGACY, 0) if q.zero_cost else Charges(q.pricing, q.cost)
    fees = dict.fromkeys(ledger.totals, 0)
    net = peak = drawdown = gross = 0
    stamps = [x.isoformat(timespec="minutes") for x in t]
    for e, x, s, p, f, n, _, why in result:
        side = "Long" if s > 0 else "Short"
        amounts = ledger.book(t[e].date(), s, p, f, n)
        gross_paise = round(amounts["gross"] * 100)
        pnl_paise = round(amounts["pnl"] * 100)
        bucket = sides[side]
        bucket["count"] += 1
        bucket["gross"] += gross_paise
        bucket["net"] += pnl_paise
        bucket["charges"] += gross_paise - pnl_paise
        if selected in ("Long", "Short") and side != selected:
            continue
        # Only the visible trades contribute to the selected equity curve.
        gross += gross_paise
        net += pnl_paise
        peak = max(peak, net)
        drawdown = max(drawdown, peak - net)
        for key, amount in amounts["fees"].items():
            fees[key] += round(amount * 100)
        exit_label = stamps[x]
        if (
            isinstance(r, Rules)
            and cutoff is not None
            and cutoff[x, 0] > 0
            and mins[e] <= r.flat
        ):
            exit_label = (
                t[x]
                .replace(hour=r.flat // 60, minute=r.flat % 60)
                .isoformat(timespec="minutes")
            )
        trades.append(
            dict(
                entry=stamps[e],
                exit=exit_label,
                **({"exit_bar": stamps[x]} if exit_label != stamps[x] else {}),
                side=side,
                price=p,
                fill=f,
                qty=n,
                **amounts,
                reason=[
                    "Stop loss",
                    "SMA exit",
                    "Square-off",
                    "Data end",
                    "Python close" if isinstance(r, PythonRules) else "Pine close",
                    "Reversal",
                    "Session end",
                ][why],
            )
        )
    # Retain a per-direction reconciliation for this exact configuration.
    sides["Both"] = {
        key: sides["Long"][key] + sides["Short"][key] for key in sides["Long"]
    }
    for bucket in sides.values():
        for key in ("gross", "charges", "net"):
            bucket[key] /= 100

    def values(arr):
        return [round(v, 3) if np.isfinite(v) else None for v in arr]

    return {
        "trades": trades,
        "direction_totals": sides,
        "gross": gross / 100,
        "charges": sum(fees.values()) / 100,
        "fees": {k: v / 100 for k, v in fees.items()},
        "net": net / 100,
        "dd": drawdown / 100,
        "bars": list(
            zip(
                stamps,
                o,
                h,
                l,
                c,
                values(upper),
                values(lower),
                values(avg),
                df["volume"].to_list(),
            )
        ),
        "days": len(t) if daily else sum(ends),
        "gaps": gaps,
        "dropped": dropped,
    }
