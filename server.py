import gzip
import json
import os
import select
import shutil
import subprocess
import threading
import uuid
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory

import duckdb
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from broker import Angel, credentials
from buckets import calculate_bucket
from engine import (
    DAY,
    PythonRules,
    Rules,
    Run,
    StockBucket,
    Strategy,
    Timeframe,
    calculate,
    sample,
    source_interval,
)
from history import History
from market_sessions import NORMAL, expected_grid, windows
from universe import STOCKS

os.umask(0o077)
root = Path("data")
root.mkdir(exist_ok=True)
lock = threading.Lock()
db = duckdb.connect("data/checkback.duckdb")
db.execute(
    "create table if not exists strategies(id varchar primary key, rules varchar)"
)
db.execute(
    "create table if not exists runs(id varchar primary key, created timestamp default current_timestamp, config varchar, net double, trades integer)"
)
db.execute(
    "insert or ignore into strategies values (?,?)",
    ["bb", Rules(name="Intraday BB").model_dump_json()],
)
db.execute(
    "create table if not exists buckets(id varchar primary key, name varchar, symbols varchar)"
)
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
angel = Angel()


@app.middleware("http")
async def secure(request: Request, call_next):
    if request.headers.get("host") not in ("127.0.0.1:8765", "localhost:8765") or (
        request.method != "GET"
        and (
            request.headers.get("origin") != "http://" + request.headers["host"]
            or request.headers.get("x-checkback") != "1"
        )
    ):
        return JSONResponse({"detail": "Local access only"}, 403)
    response = await call_next(request)
    response.headers.update(
        {
            "Cache-Control": "no-store",
            "X-Frame-Options": "DENY",
            "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
        }
    )
    return response


@app.exception_handler(RequestValidationError)
async def invalid(request, exc):
    errors = exc.errors()
    err = next((e for e in errors if "Line " in e["msg"]), errors[0])
    if "Line " in err["msg"]:
        return JSONResponse({"detail": err["msg"].removeprefix("Value error, ")}, 422)
    return JSONResponse({"detail": str(err["loc"][-1]) + ": " + err["msg"]}, 422)


@app.get("/api/state")
def state():
    with lock:
        return {
            "symbols": list(STOCKS),
            "stocks": list(STOCKS.values()),
            "connected": bool(angel.headers),
            "ready": bool(credentials()),
            "buckets": [
                {"id": k, "name": name, "symbols": json.loads(symbols)}
                for k, name, symbols in db.execute(
                    "select * from buckets order by lower(name)"
                ).fetchall()
            ],
            "strategies": [
                dict(id=k, **json.loads(v))
                for k, v in db.execute(
                    "select * from strategies order by id"
                ).fetchall()
            ],
            "runs": [
                {"id": k, "created": d, "config": json.loads(v), "net": n, "count": c}
                for k, d, v, n, c in db.execute(
                    "select * from runs order by created desc"
                ).fetchall()
            ],
        }


@app.post("/api/buckets/{key}")
def save_bucket(key: str, bucket: StockBucket):
    with lock:
        if key == "new":
            key = uuid.uuid4().hex
        elif not db.execute("select id from buckets where id=?", [key]).fetchone():
            raise HTTPException(404, "Bucket no longer exists. Create a new bucket.")
        if db.execute(
            "select id from buckets where lower(name)=lower(?) and id<>?",
            [bucket.name, key],
        ).fetchone():
            raise HTTPException(409, "A bucket with this name already exists.")
        db.execute(
            "insert or replace into buckets values (?,?,?)",
            [key, bucket.name, json.dumps(bucket.symbols)],
        )
        return key


@app.post("/api/buckets/{key}/remove")
def remove_bucket(key: uuid.UUID):
    with lock:
        db.execute("delete from buckets where id=?", [key.hex])
    return True


@app.post("/api/check-python")
def check_python(r: PythonRules):
    return {"fields": r._editor_fields}


@app.post("/api/check-pine")
def check_pine(r: Strategy):
    return True


@app.post("/api/strategy/{key}")
def save(key: str, r: Strategy):
    with lock:
        if key == "new":
            key = uuid.uuid4().hex
        db.execute(
            "insert or replace into strategies values (?,?)", [key, r.model_dump_json()]
        )
        return key


@app.post("/api/session")
def connect(data: dict):
    import re

    with lock:
        if data.get("disconnect"):
            angel.headers = None
        elif re.fullmatch("[0-9]{6}", str(data.get("otp", ""))):
            angel.connect(data["otp"])
        else:
            raise HTTPException(400, "Enter six digits.")
        return bool(angel.headers)


def candle_coverage(q, df, out):
    base = source_interval(q.interval)
    bars = out["bars"]
    # Indicators are computed on the selected timeframe, before entry filters.
    # The first eligible signal still needs another bar to fill.
    minimum = None
    if isinstance(q.rules, Rules):
        lookback = q.rules.period + int(q.rules.mode != "Bollinger breakout")
        minimum = max(lookback, q.rules.exit) + 1
    return {
        "instrument": f"{q.symbol}-{STOCKS[q.symbol]['series']}",
        "source_minutes": base,
        "source_rows": len(df),
        "first": bars[0][0],
        "last": bars[-1][0],
        "short_sessions": 0,
        "no_data_weekdays": [],
        "minimum_bars": minimum,
    }


def evaluate_stock(q: Run):
    if q.symbol not in STOCKS:
        raise HTTPException(400, "Select a stock from Nifty Total Market.")
    report = {}
    expected = None
    if q.source == "Broker":
        history = History(q, root, angel)
        with lock:
            df = history.load(report)
        expected = (
            history.grid
            if history.base == q.interval
            else expected_grid(history.sessions, q.interval)
        )["time"]
    else:
        df = sample(q)
    if not len(df):
        source = "Angel One" if q.source == "Broker" else "Sample"
        raise HTTPException(
            422,
            f"{source} returned no usable {q.symbol} candles for {q.begin} to {q.end}. Check the listing date and trading sessions.",
        )
    try:
        out = calculate(q, df, expected)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None
    report.update(candle_coverage(q, df, out))
    if expected is not None:
        report.update(verified=True, expected_candles=len(expected))
    return dict(coverage=report, **out)


def snapshot(key, q, out, result):
    path = root / (key + ".json")
    try:
        path.write_bytes(result.body)
        with lock:
            db.execute(
                "insert into runs(id,config,net,trades) values (?,?,?,?)",
                [key, q.model_dump_json(), out["net"], len(out["trades"])],
            )
    except Exception:
        path.unlink(missing_ok=True)
        raise


# Only fetch a single stock's candle file when the user opens Price. Keep a
# bounded set of recent preview charts, separate from persisted run snapshots.
previews = {}


@app.get("/api/run/{key}/bars/{symbol}")
def chart_bars(key: uuid.UUID, symbol: str):
    if symbol not in STOCKS:
        raise HTTPException(404, "Unknown stock.")
    with lock:
        temp = previews.get(key.hex)
        directory = Path(temp.name) if temp else root / key.hex
        path = directory / (symbol + ".json.gz")
        if not path.is_file():
            raise HTTPException(404, "Chart unavailable. Run the bucket again.")
        return FileResponse(
            path, media_type="application/json", headers={"Content-Encoding": "gzip"}
        )


def bucket_events(q, preview):
    key = uuid.uuid4().hex
    temp = TemporaryDirectory(prefix="checkback-") if preview else None
    directory = Path(temp.name) if temp else root / key
    directory.mkdir(exist_ok=True)
    completed = False

    def write_bars(symbol, bars):
        with gzip.open(directory / (symbol + ".json.gz"), "wb", compresslevel=1) as f:
            f.write(JSONResponse(bars).body)

    current = ""
    try:
        for event in calculate_bucket(q, evaluate_stock, write_bars):
            if "index" in event:
                current = event["symbol"]
                yield JSONResponse(event)
                continue
            event["chart_key"] = key
            result = JSONResponse(event)
            if preview:
                with lock:
                    previews[key] = temp
                    if len(previews) > 3:
                        previews.pop(next(iter(previews))).cleanup()
            else:
                snapshot(key, q, event, result)
            completed = True
            yield result
    except HTTPException as exc:
        raise HTTPException(
            exc.status_code,
            f"Bucket stopped at {current}. {exc.detail} No partial result was saved.",
        ) from None
    finally:
        if not completed:
            if temp:
                temp.cleanup()
            else:
                shutil.rmtree(directory, ignore_errors=True)


def stream_bucket(q, preview):
    try:
        for response in bucket_events(q, preview):
            yield response.body + b"\n"
    except HTTPException as exc:
        yield JSONResponse({"detail": exc.detail}).body + b"\n"
    except OSError:
        yield (
            JSONResponse(
                {"detail": "Could not store the bucket. Check free disk space."}
            ).body
            + b"\n"
        )


@app.post("/api/run")
def run(q: Run, preview: bool = False, progress: bool = False):
    if q.bucket:
        if progress:
            return StreamingResponse(
                stream_bucket(q, preview), media_type="application/x-ndjson"
            )
        for response in bucket_events(q, preview):
            result = response
        return result
    out = evaluate_stock(q)
    result = JSONResponse(dict(config=q.model_dump(mode="json"), **out))
    if not preview:
        snapshot(uuid.uuid4().hex, q, out, result)
    return result


@app.get("/api/run/{key}")
def previous(key: uuid.UUID):
    path = root / (key.hex + ".json")
    if not path.is_file():
        raise HTTPException(404, "Run not found.")
    return FileResponse(path, media_type="application/json")


class ChartTarget(BaseModel):
    symbol: str
    interval: Timeframe
    opening: int = 555
    close: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$")


navigation = threading.Lock()


@app.post("/api/tradingview")
def open_chart(target: ChartTarget):
    try:
        stamp = datetime.fromisoformat(target.close)
    except ValueError:
        raise HTTPException(422, "Invalid candle time.") from None
    minutes = stamp.hour * 60 + stamp.minute
    # Sample and legacy charts always use the regular exchange window.
    segments = NORMAL + windows(target.symbol, stamp.date(), target.interval == DAY)
    if target.symbol not in STOCKS or not any(
        start == target.opening
        and start < minutes <= end
        and (minutes == end or (minutes - start) % target.interval == 0)
        for start, end in segments
    ):
        raise HTTPException(422, "Choose a valid NSE candle.")
    node = shutil.which("node")
    if not node:
        node = next(
            (
                str(p)
                for p in sorted(
                    (Path.home() / ".local/share/node").glob("node-v*/bin/node"),
                    reverse=True,
                )
            ),
            None,
        )
    if not node:
        raise HTTPException(503, "Node.js is unavailable.")
    if not navigation.acquire(blocking=False):
        raise HTTPException(409, "Another chart is opening.")
    try:
        child = subprocess.Popen(
            [
                node,
                "tradingview.mjs",
                target.symbol,
                str(target.interval),
                target.close,
                str(target.opening),
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
            env={
                k: v
                for k, v in os.environ.items()
                if k
                in {
                    "PATH",
                    "HOME",
                    "TMPDIR",
                    "USER",
                    "LANG",
                    "LOGNAME",
                    "SHELL",
                    "__CF_USER_TEXT_ENCODING",
                }
            },
        )
        threading.Thread(target=child.wait, daemon=True).start()
        with child.stdout as pipe:
            if not select.select([pipe], [], [], 70)[0]:
                raise HTTPException(504, "TradingView took too long to open.")
            status = pipe.readline().strip()
        if status != b"submitted":
            raise HTTPException(
                502, "Could not jump automatically. Use Go to date on TradingView."
            )
        return {"submitted": True}
    finally:
        navigation.release()


app.mount("/", StaticFiles(directory="dist", html=True))
