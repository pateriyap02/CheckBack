"""Local Nifty Total Market snapshot shared by the stock picker and SmartAPI."""

import csv
import re
from pathlib import Path


def load_stocks():
    stocks = {}
    with (
        Path(__file__).with_name("nse.csv").open(encoding="utf-8-sig", newline="") as f
    ):
        for row in csv.DictReader(f):
            symbol = row["Symbol"].strip()
            series = row["Series"].strip()
            name = row["Company Name"].strip()
            if (
                not re.fullmatch(r"[A-Z0-9&-]+", symbol)
                or symbol.startswith("DUMMY")
                or symbol in stocks
                or not name
                or series not in ("EQ", "BE", "RR")
            ):
                raise ValueError(f"Invalid or duplicate NSE listing: {symbol}")
            stocks[symbol] = {"symbol": symbol, "name": name, "series": series}
    return dict(sorted(stocks.items()))


STOCKS = load_stocks()
