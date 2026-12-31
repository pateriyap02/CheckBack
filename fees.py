"""NSE cash intraday estimates. https://zerodha.com/charges/"""

from decimal import Decimal as D, ROUND_HALF_UP

FLAT = "Flat ₹20 per order"
CAPPED = "Zerodha intraday"
LEGACY = "Custom bps only"
FIELDS = (
    "Brokerage",
    "STT",
    "NSE incl. IPFT",
    "SEBI",
    "GST",
    "Stamp duty",
    "Extra costs",
)


def rounded(value, unit="0.01"):
    return value.quantize(D(unit), rounding=ROUND_HALF_UP)


class Charges:
    """Allocate changes in rounded daily totals to successive closed trades."""

    def __init__(self, model, bps):
        self.model = model
        self.bps = D(str(bps))
        self.day = None
        self.totals = dict.fromkeys(FIELDS, D(0))

    def book(self, day, side, entry, exit, qty):
        if day != self.day:
            self.day = day
            self.raw = dict.fromkeys(FIELDS, D(0))
        buy, sell = D(str(entry)) * qty, D(str(exit)) * qty
        if side < 0:
            buy, sell = sell, buy
        turnover = buy + sell
        amounts = dict.fromkeys(FIELDS, D(0))
        if self.model != LEGACY:
            brokerage = (
                D(40)
                if self.model == FLAT
                else sum(min(D(20), rounded(v * D("0.0003"))) for v in (buy, sell))
            )
            exchange = turnover * D("0.0000307")  # Includes NSE IPFT, once.
            sebi = turnover * D("0.000001")
            amounts.update(
                {
                    "Brokerage": brokerage,
                    "STT": sell * D("0.00025"),
                    "NSE incl. IPFT": exchange,
                    "SEBI": sebi,
                    "GST": (brokerage + exchange + sebi) * D("0.18"),
                    "Stamp duty": buy * D("0.00003"),
                }
            )
        amounts["Extra costs"] = turnover * self.bps / 10000
        fees = {}
        for name, value in amounts.items():
            unit = "1" if name in ("STT", "Stamp duty") else "0.01"
            previous = rounded(self.raw[name], unit)
            self.raw[name] += value
            fees[name] = rounded(self.raw[name], unit) - previous
            self.totals[name] += fees[name]
        gross = rounded(sell - buy)
        total = sum(fees.values())
        return dict(
            gross=float(gross),
            charges=float(total),
            pnl=float(gross - total),
            fees={k: float(v) for k, v in fees.items()},
        )
