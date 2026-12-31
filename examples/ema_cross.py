"""EMA crossover. CheckBack fills signals at the next candle's open."""


def strategy(df, fast_period=9, slow_period=21, allow_short=True):
    close = df["close"]
    fast = close.ewm(span=fast_period, adjust=False).mean()
    slow = close.ewm(span=slow_period, adjust=False).mean()

    rising = (fast > slow) & (fast.shift(1) <= slow.shift(1))
    falling = (fast < slow) & (fast.shift(1) >= slow.shift(1))

    return {
        "long_entry": rising,
        "long_exit": falling,
        "short_entry": falling & allow_short,
        "short_exit": rising,
        "plots": [fast, slow],
    }
