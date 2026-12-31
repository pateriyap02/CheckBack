import itertools
import os
import re
import socket
import subprocess
import time
import uuid
from datetime import date

import requests
from fastapi import HTTPException

from engine import COLS, DAY, IST, datetime, pl, source_interval, timedelta
from universe import STOCKS


# Native source intervals have separate cache namespaces. Keep existing 5m files.
def cache_prefix(symbol, base):
    return ("angel_" if base == 5 else f"angel{base}m_") + symbol + "_"


SOURCES = {1: ("ONE_MINUTE", 30), 5: ("FIVE_MINUTE", 90), DAY: ("ONE_DAY", 2000)}


def cache_files(root, symbol, base, begin, finish):
    """Filename dates locate candidate files. Only the contents prove coverage."""
    prefix = cache_prefix(symbol, base)
    files = []
    for path in root.glob(prefix + "*.parquet"):
        try:
            start, end = map(date.fromisoformat, path.stem[len(prefix) :].split("_"))
        except ValueError:
            continue
        if end >= begin and start <= finish and end >= start:
            files.append((start, end, path))
    return sorted(files, key=lambda f: f[2].stat().st_mtime_ns, reverse=True)


def credentials():
    """Angel One credentials from environment variables (see .env.example).

    Never hardcode real values or commit a credentials file.
    """
    values = tuple(
        os.environ.get(name, "").strip()
        for name in ("ANGELONE_API_KEY", "ANGELONE_USER_ID", "ANGELONE_PIN")
    )
    return values if all(values) else None

class Angel:
    headers = None

    def call(self, path, body, headers=None):
        login = headers is not None
        stage = (
            "sign-in"
            if login
            else "symbol lookup"
            if path.endswith("searchScrip")
            else "candle download"
        )
        if "fromdate" in body:
            stage += f" {body['fromdate'][:10]} to {body['todate'][:10]}"
        prefix = "Angel One " + stage
        for attempt in range(3):
            try:
                res = requests.post(
                    "https://apiconnect.angelone.in/rest/" + path,
                    json=body,
                    headers=headers if login else self.headers,
                    timeout=(8, 30),
                    allow_redirects=False,
                )
            except requests.exceptions.SSLError:
                raise HTTPException(
                    502, prefix + " failed TLS certificate verification."
                ) from None
            except requests.RequestException as exc:
                if not login and attempt < 2:
                    time.sleep(2 ** (attempt + 1))
                    continue
                reason = (
                    "timed out"
                    if isinstance(exc, requests.Timeout)
                    else "could not reach the broker"
                )
                raise HTTPException(
                    502, f"{prefix} {reason}. Check the connection and retry."
                ) from None

            # Only safe status codes and fixed messages may reach the UI.
            status = res.status_code
            try:
                obj = res.json()
            except ValueError:
                obj = None
            if not isinstance(obj, dict):
                obj = {}
            code = str(obj.get("errorcode", ""))
            code = code if re.fullmatch(r"[A-Z]{2}\d{4}", code) else ""
            label = f"{prefix} (HTTP {status}" + (f", {code}" if code else "") + ")"
            if res.ok and obj.get("status") is True and "data" in obj:
                return obj["data"]
            text = str(obj.get("message", "") or res.text[:1200]).lower()
            if status == 429 or any(
                s in text
                for s in (
                    "exceeding access rate",
                    "rate limit",
                    "too many requests",
                    "access rate exceeded",
                )
            ):
                raise HTTPException(
                    429,
                    label
                    + " — request limit reached. Wait before retrying. Completed batches are cached.",
                )
            if not login and (
                status == 401
                or code in ("AG8001", "AG8002", "AG8003")
                or any(
                    x in text
                    for x in ("invalid token", "token expired", "session expired")
                )
            ):
                self.headers = None
                raise HTTPException(
                    401,
                    label
                    + " — session rejected. Reconnect Angel One with a fresh authenticator code.",
                )
            if status == 403:
                raise HTTPException(
                    403,
                    label
                    + " — access denied. Check SmartAPI permissions and registered network. No automatic sign-out.",
                )
            if (
                not login
                and attempt < 2
                and (status in (500, 502, 503, 504) or (status == 200 and not obj))
            ):
                time.sleep(2 ** (attempt + 1))
                continue
            if not obj:
                reason = "empty or non-JSON response from the gateway. Try again later."
            elif login:
                reason = (
                    "sign-in rejected. Check the authenticator code, client ID and PIN."
                )
            else:
                reason = "request rejected or incomplete. Check historical data access."
            raise HTTPException(
                502 if not obj or status >= 500 else 400, label + " — " + reason
            )

    def connect(self, otp):
        fields = credentials()
        if not fields:
            raise HTTPException(
                400, "Set ANGELONE_API_KEY, ANGELONE_USER_ID and ANGELONE_PIN (see .env.example)."
            )
        key, user, pin = fields
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
                s.connect(("apiconnect.angelone.in", 443))
                local = s.getsockname()[0]
            public = requests.get("https://api.ipify.org", timeout=8).text.strip()
            import ipaddress

            ipaddress.ip_address(public)
        except (OSError, ValueError):
            raise HTTPException(
                502, "Cannot determine network address for SmartAPI."
            ) from None
        headers = {
            "X-PrivateKey": key,
            "X-UserType": "USER",
            "X-SourceID": "WEB",
            "X-ClientLocalIP": local,
            "X-ClientPublicIP": public,
            "X-MACAddress": ":".join(
                f"{b:02x}" for b in uuid.getnode().to_bytes(6, "big")
            ),
        }
        data = self.call(
            "auth/angelbroking/user/v1/loginByPassword",
            {"clientcode": user, "password": pin, "totp": otp},
            headers,
        )
        if not isinstance(data, dict) or not data.get("jwtToken"):
            raise HTTPException(401, "Sign-in incomplete.")
        self.headers = {**headers, "Authorization": "Bearer " + data["jwtToken"]}

    def history(self, q, root=None, report=None):
        """Raw batch reader for diagnostics. Backtests require history.History.load."""
        if q.symbol not in STOCKS:
            raise HTTPException(400, "Select an NSE stock from the list.")
        if report is None:
            report = {}
        day = timedelta(days=1)
        base = source_interval(q.interval)
        pending = [(q.begin, q.end)]
        frames = []
        rejected = 0
        excluded = []
        if root is not None:
            for start, end, path in cache_files(root, q.symbol, base, q.begin, q.end):
                if not pending:
                    break
                if not any(lo <= end and start <= hi for lo, hi in pending):
                    continue
                try:
                    frame, bad, spans = read_batch(path, q.symbol, base, start, end)
                except (OSError, ValueError, TypeError, pl.exceptions.PolarsError):
                    rejected += 1
                    continue
                for left, right in spans:
                    remaining = []
                    for lo, hi in pending:
                        if left > hi or right < lo:
                            remaining.append((lo, hi))
                            continue
                        a, b = max(left, lo), min(right, hi)
                        part = frame.filter(pl.col("time").dt.date().is_between(a, b))
                        # A large file can omit the entire selected subrange.
                        if not len(part) and any(
                            (a + i * day).weekday() < 5 for i in range((b - a).days + 1)
                        ):
                            remaining.append((lo, hi))
                            continue
                        if len(part):
                            frames.append(part)
                            excluded.extend(d for d in bad if a <= d <= b)
                        if lo < a:
                            remaining.append((lo, a - day))
                        if b < hi:
                            remaining.append((b + day, hi))
                    pending = remaining
        cached = sum(len(f) for f in frames)
        if pending:
            if not self.headers:
                lo, hi = pending[0]
                warning = "Unusable cache ignored. " if rejected else ""
                raise HTTPException(
                    401,
                    warning
                    + f"Connect Angel One to download missing {q.symbol} {'daily' if base == DAY else str(base) + '-minute'} candles from {lo} to {hi}.",
                )
            self.download(q.symbol, pending, frames, root, base, excluded)
        count = sum(len(f) for f in frames)
        report.update(
            cached=cached,
            downloaded=count - cached,
            rejected_files=rejected,
            excluded_volume=len(excluded),
        )
        if not frames:
            return pl.DataFrame(schema=COLS)
        return pl.concat(frames, how="vertical_relaxed").sort("time")

    def download(self, symbol, pending, frames, root, minutes=5, excluded=None):
        interval, batch_days = SOURCES[minutes]
        trading_symbol = symbol + "-" + STOCKS[symbol]["series"]
        base = "secure/angelbroking/"
        matches = self.call(
            base + "order/v1/searchScrip", {"exchange": "NSE", "searchscrip": symbol}
        )
        if not isinstance(matches, list):
            raise HTTPException(
                502, "Angel One symbol lookup returned no instrument list."
            )
        tokens = {
            str(m["symboltoken"]).strip()
            for m in matches
            if isinstance(m, dict)
            and m.get("tradingsymbol") == trading_symbol
            and str(m.get("exchange", "NSE")).upper() == "NSE"
            and m.get("symboltoken")
        }
        tokens.discard("")
        if not tokens:
            raise HTTPException(404, f"Angel One could not find NSE {trading_symbol}.")
        if len(tokens) != 1:
            raise HTTPException(
                422,
                f"Ambiguous NSE instrument for {trading_symbol}. No candles requested.",
            )
        token = tokens.pop()
        for lo, hi in pending:
            start = lo
            while start <= hi:
                end = min(hi, start + timedelta(days=batch_days - 1))
                time.sleep(1.1)
                batch = self.call(
                    base + "historical/v1/getCandleData",
                    {
                        "exchange": "NSE",
                        "symboltoken": str(token),
                        "interval": interval,
                        "fromdate": f"{start} 00:00"
                        if minutes == DAY
                        else f"{start} 09:15",
                        "todate": f"{end} 23:59" if minutes == DAY else f"{end} 15:29",
                    },
                )
                if batch is not None and not isinstance(batch, list):
                    raise HTTPException(
                        502,
                        f"Angel One returned invalid candle data for {start} to {end}.",
                    )
                bad = []
                try:
                    df = parse_batch(batch, start, end, minutes, bad)
                except (
                    ValueError,
                    TypeError,
                    IndexError,
                    KeyError,
                    OverflowError,
                    pl.exceptions.PolarsError,
                ):
                    raise HTTPException(
                        502,
                        f"Invalid or conflicting Angel One OHLCV for {trading_symbol} from {start} to {end}.",
                    ) from None
                if excluded is not None:
                    excluded.extend(bad)
                # A newly listed security may have no candles in early batches.
                # Keep looking for later sessions. Never cache an empty response.
                if len(df):
                    frames.append(df)
                    if root is not None:
                        path = (
                            root
                            / f"{cache_prefix(symbol, minutes)}{start}_{end}.parquet"
                        )
                        tmp = path.with_suffix(".tmp")
                        tags = batch_tags(symbol, minutes, start, end)
                        tags["checkback.excluded"] = ",".join(map(str, bad))
                        tags["checkback.rows"] = str(len(df))
                        df.write_parquet(tmp, metadata=tags)
                        tmp.replace(path)
                start = end + timedelta(days=1)


def batch_tags(symbol, minutes, start, end):
    return {
        "checkback.instrument": f"NSE:{symbol}-{STOCKS[symbol]['series']}",
        "checkback.minutes": str(minutes),
        "checkback.begin": str(start),
        "checkback.end": str(end),
    }


def validate_bars(frame, start, end, minutes, excluded):
    """Check close-labelled IST candles before a cache write or backtest."""
    if not len(frame):
        return frame
    if set(frame.columns) != set(COLS) or frame.schema["time"] != pl.Datetime("us"):
        raise ValueError("Unexpected OHLCV schema")
    frame = frame.select("time", pl.col(COLS[1:]).cast(pl.Float64))
    t, o, h, l, c, v = map(pl.col, COLS)
    m = t.dt.hour().cast(pl.Int32) * 60 + t.dt.minute()
    aligned = (
        (m == 930)
        if minutes == DAY
        else (m.is_between(555 + minutes, 930) & ((m - 555) % minutes == 0))
    )
    valid = (
        t.dt.date().is_between(start, end)
        & (t.dt.second() == 0)
        & (t.dt.microsecond() == 0)
        & aligned
        & pl.all_horizontal(pl.col(COLS[1:]).is_finite())
        & (l > 0)
        & (o >= l)
        & (c >= l)
        & (h >= o)
        & (h >= c)
    )
    if not frame.select(valid.fill_null(False).all()).item():
        raise ValueError("Invalid OHLCV or candle timestamp")
    if frame["time"].n_unique() != len(frame):
        frame = frame.unique()
        if frame["time"].n_unique() != len(frame):
            raise ValueError("Conflicting candles at the same time")
    # Negative volume can occur in historical broker files. Never feed it
    # into indicators, aggregates or the volume profile, or invent a substitute.
    if frame["volume"].min() < 0:
        excluded.extend(frame.filter(v < 0)["time"].dt.date().to_list())
        frame = frame.filter(v >= 0)
    return frame.sort("time")


def read_batch(path, symbol, minutes, start, end):
    meta = pl.read_parquet_metadata(path)
    tagged = any(k.startswith("checkback.") for k in meta)
    if tagged:
        if any(
            meta.get(k) != v for k, v in batch_tags(symbol, minutes, start, end).items()
        ):
            raise ValueError("Cache identity mismatch")
    elif STOCKS[symbol]["series"] != "EQ":
        raise ValueError("Legacy cache has no series tag")
    bad = [
        date.fromisoformat(d)
        for d in meta.get("checkback.excluded", "").split(",")
        if d
    ]
    raw = pl.read_parquet(path)
    if tagged and meta.get("checkback.rows") != str(len(raw)):
        raise ValueError("Incomplete cache")
    frame = validate_bars(raw, start, end, minutes, bad)
    if not len(frame):
        raise ValueError("Empty cache")
    if tagged:
        return frame, bad, [(start, end)]
    # Older files recorded requested dates only. Treat long unverified holes
    # as missing ranges so other files or the broker can supply them.
    dates = frame["time"].dt.date().unique(maintain_order=True).to_list()
    left = start if (dates[0] - start).days < 7 else dates[0]
    spans = []
    for prev, current in itertools.pairwise(dates):
        if (current - prev).days > 7:
            spans.append((left, prev))
            left = current
    spans.append((left, end if (end - dates[-1]).days < 7 else dates[-1]))
    return frame, bad, spans


def parse_batch(batch, start, end, minutes=5, excluded=None):
    rows = []
    for bar in batch or []:
        dt = datetime.fromisoformat(bar[0])
        if dt.tzinfo:
            dt = dt.astimezone(IST).replace(tzinfo=None)
        if not start <= dt.date() <= end:
            continue
        if minutes != DAY and not 555 <= dt.hour * 60 + dt.minute < 930:
            continue
        o, h, l, c, v = map(float, bar[1:6])
        close = (
            dt.replace(hour=15, minute=30)
            if minutes == DAY
            else dt + timedelta(minutes=minutes)
        )
        rows.append((close, o, h, l, c, v))
    frame = pl.DataFrame(rows, schema=COLS, orient="row")
    return validate_bars(
        frame, start, end, minutes, excluded if excluded is not None else []
    )
