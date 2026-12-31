"""Run the existing strategy independently on each bucket member."""

from itertools import groupby

from fastapi import HTTPException

from engine import Run


def paise(amount):
    return round(amount * 100)


def stock_budget(q: Run):
    size = len(q.bucket.symbols)
    if q.bucket.allocation == "split":
        return q.capital // size, q.capital
    return q.capital, q.capital * size


def combined_drawdown(trades):
    # All exits with the same IST close are one equity observation. Sorting
    # symbols differently must never manufacture a peak or a deeper drawdown.
    equity = peak = drop = 0
    for _, closing in groupby(trades, key=lambda t: t["exit"]):
        equity += sum(paise(t["pnl"]) for t in closing)
        peak = max(peak, equity)
        drop = max(drop, peak - equity)
    return drop / 100


def totals(rows):
    return {key: sum(paise(row[key]) for row in rows) / 100 for key in rows[0]}


def calculate_bucket(q: Run, evaluate, write_bars):
    """Yield progress followed by a complete result. Keep one chart in memory."""
    budget, total = stock_budget(q)
    members = []
    trades = []
    dates = set()
    for index, symbol in enumerate(q.bucket.symbols, 1):
        yield {"index": index, "symbol": symbol, "total": len(q.bucket.symbols)}
        single = q.model_copy(
            update={"symbol": symbol, "capital": budget, "bucket": None}
        )
        part = evaluate(single)
        bars = part.pop("bars")
        if q.source == "Broker":
            coverage = part.get("coverage", {})
            if (
                not coverage.get("verified")
                or part["gaps"]
                or part["dropped"]
                or len(bars) != coverage.get("expected_candles")
                or coverage.get("source_rows") != coverage.get("expected_rows")
            ):
                raise HTTPException(
                    422, f"Incomplete broker candle coverage for {symbol}."
                )
        dates.update(bar[0][:10] for bar in bars)
        write_bars(symbol, bars)
        rows = part.pop("trades")
        members.append(
            dict(
                symbol=symbol,
                candles=len(bars),
                count=len(rows),
                wins=sum(t["pnl"] > 0 for t in rows),
                **part,
            )
        )
        del bars
        for trade in rows:
            trade["symbol"] = symbol
        trades.extend(rows)

    trades.sort(key=lambda t: (t["exit"], t["symbol"]))
    sides = {}
    for side in ("Long", "Short", "Both"):
        rows = [m["direction_totals"][side] for m in members]
        sides[side] = {
            **totals(rows),
            "count": sum(row["count"] for row in rows),
        }
    yield {
        "config": q.model_dump(mode="json"),
        "members": members,
        "capital_per_stock": budget,
        "total_capital": total,
        "first": min(m["coverage"]["first"] for m in members),
        "days": len(dates),
        "trades": trades,
        "fees": totals([m["fees"] for m in members]),
        "direction_totals": sides,
        "dd": combined_drawdown(trades),
        **{k: sum(m[k] for m in members) for k in ("gaps", "dropped", "candles")},
        **{
            k: sum(paise(m[k]) for m in members) / 100
            for k in ("gross", "net", "charges")
        },
    }
