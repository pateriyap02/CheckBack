"""Small Pine expression interpreter. No execution of user-provided Python or JS."""

import ast
import operator
import re

import numpy as np
import polars as pl

OPS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: np.divide,
    ast.Gt: operator.gt,
    ast.Lt: operator.lt,
    ast.GtE: operator.ge,
    ast.LtE: operator.le,
    ast.Eq: operator.eq,
    ast.NotEq: operator.ne,
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def name(node):
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name):
        return node.value.id + "." + node.attr
    return ""


def prepare(source):
    lines = []
    for i, line in enumerate(source.expandtabs(4).splitlines(), 1):
        line = re.sub(
            r"""("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|//.*""",
            lambda m: m[1] or "",
            line,
        ).rstrip()
        if line.lstrip().startswith("if "):
            line += ":"
        require(len(line) <= 1200 and i <= 400, f"Line {i} exceeds the import limits")
        lines.append(line)
    try:
        tree = ast.parse("\n".join(lines))
    except SyntaxError as exc:
        raise ValueError(
            f"Line {exc.lineno} — unsupported syntax. Use simple assignments and indented if blocks."
        ) from None
    except RecursionError:
        raise ValueError("Script too deeply nested") from None
    require(len(list(ast.walk(tree))) <= 1200, "Script too complex")
    return tree.body


def signals(source, df):
    env = {
        k: df[k].to_numpy().astype(float)
        for k in ("open", "high", "low", "close", "volume")
    }
    env.update(
        true=True,
        false=False,
        hl2=(env["high"] + env["low"]) / 2,
        hlc3=(env["high"] + env["low"] + env["close"]) / 3,
    )
    orders = []
    plots = []
    declared = False
    line = 1

    def series(v):
        require(
            isinstance(v, np.ndarray) and v.shape == (len(df),),
            "Expected a price or indicator series",
        )
        return pl.Series(v).fill_nan(None)

    def boolean(v):
        require(
            isinstance(v, (bool, np.bool_))
            or (isinstance(v, np.ndarray) and v.dtype == bool),
            "Expected a true/false condition",
        )
        return v

    def expr(n):
        if isinstance(n, ast.Constant) and type(n.value) in (int, float):
            require(abs(n.value) <= 1e12, "Numeric constant too large")
            return n.value
        if isinstance(n, ast.Name):
            require(n.id in env, "Unknown variable " + n.id)
            return env[n.id]
        if isinstance(n, ast.Subscript):
            offset = expr(n.slice)
            require(
                type(offset) == int and 0 <= offset <= 5000,
                "History index must be 0–5000",
            )
            return series(expr(n.value)).shift(offset).to_numpy()
        if isinstance(n, ast.UnaryOp):
            a = expr(n.operand)
            if isinstance(n.op, ast.Not):
                return np.logical_not(boolean(a))
            if isinstance(n.op, ast.USub):
                return -a
        if isinstance(n, ast.BoolOp):
            fn = np.logical_and if isinstance(n.op, ast.And) else np.logical_or
            result = boolean(expr(n.values[0]))
            for v in n.values[1:]:
                result = fn(result, boolean(expr(v)))
            return result
        if isinstance(n, (ast.BinOp, ast.Compare)):
            if isinstance(n, ast.Compare):
                require(len(n.ops) == 1, "Use and between comparisons")
                op, right = n.ops[0], n.comparators[0]
            else:
                op, right = n.op, n.right
            require(type(op) in OPS, "Unsupported operator")
            a, b = expr(n.left), expr(right)
            require(
                not isinstance(a, tuple) and not isinstance(b, tuple),
                "Unpack ta.bb before arithmetic",
            )
            if type(a) == int and type(b) == int:
                require(abs(a) <= 1e12 and abs(b) <= 1e12, "Integer too large")
            out = OPS[type(op)](a, b)
            if isinstance(n, ast.Compare):
                return out & np.isfinite(a) & np.isfinite(b)
            return out
        if isinstance(n, ast.Call):
            fn = name(n.func)
            args = n.args
            if fn in (
                "input",
                "input.int",
                "input.float",
                "input.bool",
                "input.source",
            ):
                require(
                    all(
                        k.arg
                        in (
                            "title",
                            "minval",
                            "maxval",
                            "step",
                            "defval",
                            "group",
                            "tooltip",
                        )
                        for k in n.keywords
                    )
                    and len(args) <= 2,
                    "Only simple inputs are supported",
                )
                default = (
                    args[0]
                    if args
                    else next((k.value for k in n.keywords if k.arg == "defval"), None)
                )
                return expr(default)
            require(not n.keywords, "Use positional arguments for " + fn)
            if fn in ("math.abs", "abs") and len(args) == 1:
                return np.abs(expr(args[0]))
            if fn in ("ta.crossover", "ta.crossunder", "ta.cross") and len(args) == 2:
                delta = np.subtract(expr(args[0]), expr(args[1]))
                prev = series(delta).shift(1).to_numpy()
                up = (prev <= 0) & (delta > 0)
                down = (prev >= 0) & (delta < 0)
                return (
                    up
                    if fn == "ta.crossover"
                    else down
                    if fn == "ta.crossunder"
                    else up | down
                )
            if fn in (
                "ta.sma",
                "ta.ema",
                "ta.stdev",
                "ta.highest",
                "ta.lowest",
                "ta.rsi",
                "ta.bb",
            ):
                require(
                    len(args) == (3 if fn == "ta.bb" else 2),
                    "Check arguments for " + fn,
                )
                a = series(expr(args[0]))
                period = expr(args[1])
                require(
                    type(period) == int and 1 <= period <= 5000,
                    "Length must be an integer from 1 to 5000",
                )
                if fn == "ta.ema":
                    return a.ewm_mean(span=period, adjust=False).to_numpy()
                if fn == "ta.sma":
                    return a.rolling_mean(period).to_numpy()
                if fn == "ta.highest":
                    return a.rolling_max(period).to_numpy()
                if fn == "ta.lowest":
                    return a.rolling_min(period).to_numpy()
                if fn == "ta.rsi":
                    d = a.diff()

                    def rma(v):
                        seed = v.rolling_mean(period)
                        valid = np.flatnonzero(seed.is_not_null().to_numpy())
                        if not len(valid):
                            return np.full(len(df), np.nan)
                        i = int(valid[0])
                        return np.r_[
                            np.full(i, np.nan),
                            pl.concat([seed.slice(i, 1), v.slice(i + 1)])
                            .ewm_mean(alpha=1 / period, adjust=False)
                            .to_numpy(),
                        ]

                    gain, loss = (
                        rma(d.clip(lower_bound=0)),
                        rma((-d).clip(lower_bound=0)),
                    )
                    return 100 * gain / (gain + loss)
                sd = a.rolling_std(period, ddof=0).to_numpy()
                if fn == "ta.stdev":
                    return sd
                mid = a.rolling_mean(period).to_numpy()
                multiple = expr(args[2])
                require(type(multiple) in (int, float), "Invalid multiplier")
                width = sd * multiple
                return mid, mid + width, mid - width
            raise ValueError("Unsupported function " + fn)
        raise ValueError("Unsupported expression " + name(n))

    def statement(node, condition=True, depth=0):
        nonlocal declared, line
        line = node.lineno
        if isinstance(node, ast.If):
            require(
                declared and not node.orelse and depth < 4,
                "Only simple if blocks without else are supported",
            )
            mask = np.logical_and(condition, boolean(expr(node.test)))
            for child in node.body:
                statement(child, mask, depth + 1)
            return
        if isinstance(node, ast.Assign):
            require(
                declared and depth == 0 and len(node.targets) == 1,
                "Use top-level assignments after strategy()",
            )
            target = node.targets[0]
            result = expr(node.value)
            keys = target.elts if isinstance(target, ast.List) else [target]
            values = result if isinstance(result, tuple) else [result]
            require(
                len(keys) == len(values) and len(env) < 80,
                "Check assignment or variable limit",
            )
            for key, val in zip(keys, values):
                require(
                    isinstance(key, ast.Name) and key.id not in env,
                    "Use unique variable names",
                )
                env[key.id] = val
            return
        require(
            isinstance(node, ast.Expr) and isinstance(node.value, ast.Call),
            "Unsupported statement",
        )
        call = node.value
        fn = name(call.func)
        args = call.args
        kw = {k.arg: k.value for k in call.keywords}
        require(len(kw) == len(call.keywords), "Duplicate argument")
        if fn == "strategy":
            require(
                not declared
                and len(args) <= 1
                and set(kw)
                <= {
                    "title",
                    "shorttitle",
                    "overlay",
                    "initial_capital",
                    "default_qty_type",
                    "default_qty_value",
                    "commission_type",
                    "commission_value",
                    "currency",
                    "max_bars_back",
                    "pyramiding",
                    "process_orders_on_close",
                },
                "Unsupported strategy settings",
            )
            title = args[0] if args else kw.get("title")
            require(
                isinstance(title, ast.Constant) and isinstance(title.value, str),
                "Provide a strategy title",
            )
            for k in ("pyramiding", "process_orders_on_close"):
                if k in kw:
                    require(
                        expr(kw[k]) in (False, 0),
                        "Only next-open fills without pyramiding supported",
                    )
            declared = True
            return
        require(declared, "Start with strategy()")
        if fn == "plot":
            require(depth == 0 and args, "Use plot(series)")
            v = expr(args[0])
            if isinstance(v, np.ndarray) and len(plots) < 3:
                plots.append(v)
            return
        require(
            fn in ("strategy.entry", "strategy.close", "strategy.close_all"),
            "Unsupported command " + fn,
        )
        fields = {
            "strategy.entry": ["id", "direction"],
            "strategy.close": ["id"],
            "strategy.close_all": [],
        }[fn]
        require(
            len(args) <= len(fields) and set(kw) <= set(fields + ["when", "comment"]),
            "Unsupported order settings. Use market orders without explicit sizing.",
        )
        for k, v in zip(fields, args):
            require(k not in kw, "Duplicate argument")
            kw[k] = v
        if "when" in kw:
            condition = np.logical_and(condition, boolean(expr(kw["when"])))
        key = kw.get("id")
        if fields:
            require(
                isinstance(key, ast.Constant)
                and isinstance(key.value, str)
                and key.value,
                "Use a literal order ID",
            )
        direction = 0
        if fn == "strategy.entry":
            direction = {"strategy.long": 1, "strategy.short": -1}.get(
                name(kw.get("direction"))
            )
            require(direction, "Use strategy.long or strategy.short")
        orders.append(
            (
                direction,
                key.value if key else None,
                np.broadcast_to(condition, (len(df),)),
            )
        )
        require(len(orders) <= 24, "Limit of 24 order commands")

    try:
        with np.errstate(all="ignore"):
            for node in prepare(source):
                statement(node)
        require(any(s for s, _, _ in orders), "Include a strategy.entry order")
    except (
        ValueError,
        TypeError,
        OverflowError,
        ArithmeticError,
        RecursionError,
        pl.exceptions.PolarsError,
    ) as exc:
        raise ValueError(f"Line {line} — {exc}") from None
    return orders, plots


def simulate_pine(source, df, capital, ends, filters, daily=False):
    orders, plots = signals(source, df)
    return simulate_orders(orders, plots, df, capital, ends, filters, daily)


def simulate_orders(orders, plots, df, capital, ends, filters, daily=False):
    """Next-open fills for script strategies, independent of source syntax."""
    start, last = (555, 930) if daily else (filters.window or (555, 930))
    times = df["time"].to_list()
    allowed = {"Long": (1,), "Short": (-1,)}.get(filters.direction, (1, -1))
    o, c = df["open"].to_numpy(), df["close"].to_numpy()
    events = []
    side = 0
    active = None
    entry = qty = 0
    for i in range(len(df)):
        if i and not ends[i - 1]:
            for direction, key, mask in orders:
                if (
                    not mask[i - 1]
                    or direction == side
                    or (not direction and key and key != active)
                ):
                    continue
                if side:
                    events.append(
                        (entry, i, side, o[entry], o[i], qty, 0, 5 if direction else 4)
                    )
                    side = 0
                if direction:
                    # Preserve the close leg of a reversal even if the new entry is filtered.
                    minute = times[i].hour * 60 + times[i].minute
                    if direction not in allowed or not start <= minute <= last:
                        continue
                    qty = int(capital / o[i])
                    if qty:
                        entry, side, active = i, direction, key
                if direction:
                    break
        if ends[i] and side:
            events.append((entry, i, side, o[entry], c[i], qty, 0, 3 if daily else 6))
            side = 0
    return events, (plots + [np.full(len(df), np.nan)] * 3)[:3]
