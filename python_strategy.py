"""Read Python strategy functions as data. Never import or execute uploaded code."""

import ast
import operator
import re

import numpy as np
import polars as pl

PRICES = ("open", "high", "low", "close", "volume")
SIGNALS = ("long_entry", "short_entry", "long_exit", "short_exit")
OPS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.BitAnd: operator.and_,
    ast.BitOr: operator.or_,
    ast.Gt: operator.gt,
    ast.Lt: operator.lt,
    ast.GtE: operator.ge,
    ast.LtE: operator.le,
    ast.Eq: operator.eq,
    ast.NotEq: operator.ne,
}
COMPARISONS = {
    ">": "Above",
    "<": "Below",
    ">=": "At or above",
    "<=": "At or below",
    "==": "Equal",
    "!=": "Not equal",
}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def literal(node):
    if isinstance(node, ast.Constant) and type(node.value) in (int, float, bool):
        require(abs(node.value) <= 1e12, "Numeric constant too large")
        return node.value
    if (
        isinstance(node, ast.UnaryOp)
        and isinstance(node.op, (ast.USub, ast.UAdd))
        and isinstance(node.operand, ast.Constant)
    ):
        val = literal(node.operand)
        require(type(val) is not bool, "Expected a number")
        return -val if isinstance(node.op, ast.USub) else val
    raise ValueError("Use a numeric or True/False default")


def key(node):
    require(
        isinstance(node, ast.Constant)
        and type(node.value) is str
        and 0 < len(node.value) <= 80,
        'Use a literal column name such as df["close"]',
    )
    return node.value


def is_doc(node):
    return (
        isinstance(node, ast.Expr)
        and isinstance(node.value, ast.Constant)
        and isinstance(node.value.value, str)
    )


def field(source, node, name, group="Inputs", **opts):
    # CPython columns are UTF-8 bytes, JS string indexes are UTF-16 code units.
    lines = source.split("\n")

    def offset(line, col):
        head = "\n".join(lines[: line - 1] + [lines[line - 1].encode()[:col].decode()])
        return len(head.encode("utf-16-le")) // 2

    label = name.replace("_", " ").strip()
    text = ast.get_source_segment(source, node)
    if text in ("True", "False"):
        opts["options"] = {"True": "On", "False": "Off"}
    return {
        "label": label[:1].upper() + label[1:],
        "group": group,
        "text": text,
        "start": offset(node.lineno, node.col_offset),
        "end": offset(node.end_lineno, node.end_col_offset),
        **opts,
    }


def period(value, low=1):
    require(
        type(value) is int and low <= value <= 5000,
        f"Use an integer from {low} to 5000. Future candles are unavailable.",
    )
    return value


def series(v):
    require(isinstance(v, pl.Series), "Expected a candle series")
    return v


def is_bool(value):
    return (
        type(value) is bool
        or isinstance(value, pl.Series)
        and value.dtype == pl.Boolean
    )


def boolean(v):
    require(
        is_bool(v),
        "Use a boolean condition. Combine comparisons with & or | and parentheses.",
    )
    return v


def arguments(call, names, defaults):
    require(len(call.args) <= len(names), "Too many arguments")
    args = dict(zip(names, call.args))
    for k in call.keywords:
        require(
            k.arg in names and k.arg not in args, "Unsupported or duplicate argument"
        )
        args[k.arg] = k.value
    require(all(n in args or n in defaults for n in names), "Missing argument")
    return args


class Reader:
    def __init__(self, source, df, inspect):
        self.source = source.replace("\r\n", "\n").replace("\r", "\n")
        self.size = len(df)
        self.columns = {k: df[k].cast(pl.Float64) for k in PRICES}
        self.env = {}
        self.inspect = inspect
        self.fields = []
        self.line = 1
        self.frame = ""
        self.label = ""

    def add_field(self, node, label, group="Inputs", **opts):
        if self.inspect:
            self.fields.append(field(self.source, node, label, group, **opts))

    def read(self):
        require(
            len(self.source) <= 24000 and len(self.source.splitlines()) <= 400,
            "Limit scripts to 24,000 characters and 400 lines",
        )
        try:
            tree = ast.parse(self.source)
        except SyntaxError as e:
            self.line = e.lineno or 1
            raise ValueError(e.msg) from None
        require(sum(1 for _ in ast.walk(tree)) <= 1200, "Script too complex")
        body = tree.body[:]
        if body and is_doc(body[0]):
            body.pop(0)
        # Recognize conventional type/import declarations as syntax only.
        while body and isinstance(body[0], ast.Import):
            entry = body.pop(0)
            self.line = entry.lineno
            require(
                all(
                    (a.name, a.asname) in (("numpy", "np"), ("pandas", "pd"))
                    for a in entry.names
                ),
                "Only import numpy as np and import pandas as pd declarations are supported",
            )
        while body and isinstance(body[0], ast.Assign):
            item = body.pop(0)
            self.line = item.lineno
            require(
                len(item.targets) == 1 and isinstance(item.targets[0], ast.Name),
                "Use named numeric or boolean constants",
            )
            self.bind(item.targets[0].id, item.value)
        self.line = body[0].lineno if body else 1
        require(
            len(body) == 1
            and isinstance(body[0], ast.FunctionDef)
            and body[0].name in ("strategy", "generate_signals"),
            "Define one function named strategy(df, ...) or generate_signals(df, ...)",
        )
        fn = body[0]
        args = fn.args
        require(
            not (
                fn.decorator_list
                or getattr(fn, "type_params", [])
                or args.vararg
                or args.kwarg
                or args.kwonlyargs
                or args.posonlyargs
            )
            and len(args.args) == len(args.defaults) + 1,
            "Use one dataframe argument followed by optional named parameters with defaults",
        )
        for a in [fn.returns] + [p.annotation for p in args.args]:
            require(
                a is None
                or ast.unparse(a) in ("pd.DataFrame", "dict", "float", "int", "bool"),
                "Unsupported type annotation",
            )
        self.frame = args.args[0].arg
        require(
            self.frame not in self.env and self.frame not in ("np", "pd", "abs"),
            "Use a distinct dataframe name",
        )
        for param, value in zip(args.args[1:], args.defaults):
            self.line = param.lineno
            self.bind(param.arg, value)
        items = fn.body
        if items and is_doc(items[0]):
            items = items[1:]
        for node in items:
            self.line = node.lineno
            require(len(self.env) + len(self.columns) < 70, "Too many variables")
            if isinstance(node, ast.Return):
                require(
                    node is items[-1], "Return signals once, at the end of the function"
                )
                return self.output(node.value)
            require(
                isinstance(node, ast.Assign) and len(node.targets) == 1,
                "Use column calculations and a final return. Loops, if blocks and other statements are unsupported.",
            )
            target = node.targets[0]
            if isinstance(target, ast.Name):
                if target.id == self.frame:
                    call = node.value
                    require(
                        isinstance(call, ast.Call)
                        and isinstance(call.func, ast.Attribute)
                        and self.is_frame(call.func.value)
                        and call.func.attr == "copy"
                        and not (call.args or call.keywords),
                        "Only df = df.copy() can replace the dataframe",
                    )
                    continue
                self.label = target.id
                require(target.id not in ("np", "pd", "abs"), "Reserved name")
                result = self.expr(node.value)
                if isinstance(node.value, ast.Constant) or (
                    isinstance(node.value, ast.UnaryOp)
                    and isinstance(node.value.op, (ast.USub, ast.UAdd))
                    and isinstance(node.value.operand, ast.Constant)
                ):
                    self.add_field(node.value, self.label)
                self.env[target.id] = result
            else:
                require(
                    isinstance(target, ast.Subscript) and self.is_frame(target.value),
                    "Assign to a name or a dataframe column",
                )
                self.label = key(target.slice)
                require(
                    self.label not in PRICES, "Keep original OHLCV columns unchanged"
                )
                self.columns[self.label] = self.expr(node.value)
        raise ValueError(
            "Return a signal dictionary or a dataframe with signal columns"
        )

    def bind(self, name, node):
        require(
            name not in self.env and name not in (self.frame, "np", "pd", "abs"),
            "Use unique parameter names",
        )
        self.env[name] = literal(node)
        self.add_field(node, name)

    def is_frame(self, n):
        return isinstance(n, ast.Name) and n.id == self.frame

    def expr(self, node):
        self.line = node.lineno
        if isinstance(node, ast.Constant):
            return literal(node)
        if isinstance(node, ast.Name):
            require(node.id in self.env, "Unknown variable " + node.id)
            return self.env[node.id]
        if isinstance(node, (ast.Attribute, ast.Subscript)) and self.is_frame(
            node.value
        ):
            column = node.attr if isinstance(node, ast.Attribute) else key(node.slice)
            require(column in self.columns, "Unknown candle column " + column)
            return self.columns[column]
        if isinstance(node, ast.UnaryOp):
            v = self.expr(node.operand)
            if isinstance(node.op, ast.Invert):
                return ~series(boolean(v))
            if isinstance(node.op, ast.Not) and type(v) is bool:
                return not v
            if isinstance(node.op, (ast.USub, ast.UAdd)):
                require(not is_bool(v), "Expected a number")
                return -v if isinstance(node.op, ast.USub) else v
        if isinstance(node, (ast.Compare, ast.BinOp)):
            compare = isinstance(node, ast.Compare)
            if compare:
                require(len(node.ops) == 1, "Use & between parenthesized comparisons")
                op, right = node.ops[0], node.comparators[0]
            else:
                op, right = node.op, node.right
            require(type(op) in OPS, "Unsupported operator")
            a, b = self.expr(node.left), self.expr(right)
            self.line = node.lineno
            if compare:
                if isinstance(right, ast.Constant) and type(b) in (float, int):
                    self.add_field(
                        right, (self.label or "Signal") + " threshold", "Conditions"
                    )
                if self.inspect and node.left.end_lineno == right.lineno:
                    left = node.left.end_col_offset
                    part = self.source.split("\n")[right.lineno - 1].encode()[
                        left : right.col_offset
                    ]
                    match = re.search(rb">=|<=|==|!=|>|<", part)
                    if match:
                        token = ast.Constant(
                            lineno=right.lineno,
                            end_lineno=right.lineno,
                            col_offset=left + match.start(),
                            end_col_offset=left + match.end(),
                        )
                        operands = f"{ast.unparse(node.left)} / {ast.unparse(right)}"
                        self.add_field(
                            token,
                            (self.label or "Signal") + " · " + operands[:75],
                            "Conditions",
                            options=COMPARISONS,
                        )
            elif isinstance(op, (ast.BitAnd, ast.BitOr)):
                boolean(a)
                boolean(b)
            else:
                require(not (is_bool(a) or is_bool(b)), "Expected numeric operands")
                if isinstance(right, ast.Constant) and isinstance(
                    op, (ast.Mult, ast.Div)
                ):
                    self.add_field(
                        right,
                        (self.label or "Indicator")
                        + (" multiplier" if isinstance(op, ast.Mult) else " divisor"),
                        "Indicators",
                    )
            out = OPS[type(op)](a, b)
            if isinstance(out, pl.Series):
                if compare:
                    return out.fill_null(False)
                return out if is_bool(out) else out.fill_nan(None)
            require(
                type(out) in (int, float, bool) and abs(out) <= 1e12,
                "Invalid scalar result",
            )
            return out
        if isinstance(node, ast.Call):
            return self.call(node)
        raise ValueError(
            "Unsupported expression. Use OHLCV columns, arithmetic, comparisons and supported series methods."
        )

    def call(self, call):
        fn = call.func
        if isinstance(fn, ast.Name) and fn.id == "abs":
            require(len(call.args) == 1 and not call.keywords, "Use abs(value)")
            return abs(self.expr(call.args[0]))
        require(isinstance(fn, ast.Attribute), "Unsupported function")
        method = fn.attr
        if isinstance(fn.value, ast.Name) and fn.value.id == "np":
            if method == "abs" and len(call.args) == 1 and not call.keywords:
                return abs(self.expr(call.args[0]))
            require(
                method == "where" and len(call.args) == 3 and not call.keywords,
                "Use np.abs or np.where(condition, a, b)",
            )
            test, a, b = map(self.expr, call.args)
            mask = series(boolean(test)).fill_null(False)
            return self.broadcast(a).zip_with(mask, self.broadcast(b))
        chain = fn.value
        if (
            isinstance(chain, ast.Call)
            and isinstance(chain.func, ast.Attribute)
            and chain.func.attr in ("rolling", "ewm")
        ):
            v = series(self.expr(chain.func.value))
            ewm = chain.func.attr == "ewm"
            unit = "span" if ewm else "window"
            if ewm:
                require(
                    not chain.args
                    and method == "mean"
                    and not (call.args or call.keywords),
                    "Use .ewm(span=period, adjust=False).mean()",
                )
            args = arguments(
                chain, [unit, "adjust"] if ewm else [unit], {"adjust": True}
            )
            size = period(self.expr(args[unit]))
            if isinstance(args[unit], ast.Constant):
                self.add_field(
                    args[unit],
                    (self.label or "Indicator") + " period",
                    "Indicators",
                    min=1,
                    max=5000,
                    step=1,
                )
            if ewm:
                adjust = self.expr(args["adjust"]) if "adjust" in args else True
                require(type(adjust) is bool, "adjust must be True or False")
                return v.ewm_mean(span=size, adjust=adjust).forward_fill()
            if method == "std":
                kw = arguments(call, ["ddof"], {"ddof": 1})
                ddof = self.expr(kw["ddof"]) if kw else 1
                require(type(ddof) is int and ddof in (0, 1), "Use ddof=0 or ddof=1")
                return v.rolling_std(size, ddof=ddof)
            choices = {
                "mean": v.rolling_mean,
                "sum": v.rolling_sum,
                "max": v.rolling_max,
                "min": v.rolling_min,
            }
            require(
                method in choices and not (call.args or call.keywords),
                "Use rolling mean, sum, std, min or max",
            )
            return choices[method](size)
        v = series(self.expr(fn.value))
        if method in ("shift", "diff", "pct_change"):
            kw = arguments(call, ["periods"], {"periods": 1})
            n = period(self.expr(kw["periods"]), 0) if kw else 1
            if method == "shift":
                return v.shift(n)
            if method == "diff":
                return v - v.shift(n)
            return (v / v.shift(n) - 1).fill_nan(None)
        if method in ("abs", "notna", "isna") and not (call.args or call.keywords):
            return {"abs": v.abs, "notna": v.is_not_null, "isna": v.is_null}[method]()
        if method == "fillna" and len(call.args) == 1 and not call.keywords:
            value = self.expr(call.args[0])
            require(type(value) in (bool, int, float), "Fill with a constant")
            return v.fill_null(value)
        raise ValueError("Unsupported series method " + method)

    def broadcast(self, value):
        if isinstance(value, pl.Series):
            return value
        return pl.Series(np.full(self.size, value))

    def output(self, n):
        require(n is not None, "Return signals")
        if (
            isinstance(n, ast.Call)
            and isinstance(n.func, ast.Attribute)
            and isinstance(n.func.value, ast.Name)
            and n.func.value.id == "pd"
            and n.func.attr == "DataFrame"
        ):
            require(
                len(n.args) == 1
                and isinstance(n.args[0], ast.Dict)
                and (
                    not n.keywords
                    or (
                        len(n.keywords) == 1
                        and n.keywords[0].arg == "index"
                        and isinstance(n.keywords[0].value, ast.Attribute)
                        and self.is_frame(n.keywords[0].value.value)
                        and n.keywords[0].value.attr == "index"
                    )
                ),
                "Use pd.DataFrame with a signal dictionary and optional index=df.index",
            )
            n = n.args[0]
        if self.is_frame(n):
            values = {
                k: v for k, v in self.columns.items() if k in SIGNALS or k == "signal"
            }
        elif isinstance(n, ast.Dict):
            values = {}
            for k, node in zip(n.keys, n.values):
                self.line = node.lineno
                label = self.label = key(k)
                require(
                    label in (*SIGNALS, "signal", "plots") and label not in values,
                    "Unknown or duplicate output " + label,
                )
                if label == "plots":
                    require(
                        isinstance(node, (ast.Tuple, ast.List)) and len(node.elts) <= 3,
                        "Return up to three plot series",
                    )
                    values[label] = [
                        series(self.expr(v)).cast(pl.Float64).to_numpy()
                        for v in node.elts
                    ]
                else:
                    values[label] = self.expr(node)
        else:
            values = {"signal": self.expr(n)}
        plots = values.pop("plots", [])
        if "signal" in values:
            target = series(values["signal"])
            require(
                len(values) == 1
                and not is_bool(target)
                and target.cast(pl.Float64)
                .is_in([-1.0, 0.0, 1.0])
                .fill_null(False)
                .all(),
                "Return a target signal series of -1, 0 or 1, or a dictionary of boolean entry and exit signals",
            )
            flat = target == 0
            values = {
                "long_entry": target == 1,
                "short_entry": target == -1,
                "long_exit": flat,
                "short_exit": flat,
            }
        require(
            "long_entry" in values or "short_entry" in values,
            "Include long_entry or short_entry",
        )
        masks = {
            k: self.broadcast(boolean(v)).fill_null(False).to_numpy()
            for k, v in values.items()
        }
        if not self.inspect and "long_entry" in masks and "short_entry" in masks:
            require(
                not (masks["long_entry"] & masks["short_entry"]).any(),
                "Long and short entries overlap on the same candle",
            )
        orders = [
            (direction, side, masks[k])
            for k, direction, side in zip(SIGNALS, (1, -1, 0, 0), ("L", "S", "L", "S"))
            if k in masks
        ]
        return orders, plots


def read_strategy(source, df=None):
    inspect = df is None
    if inspect:
        df = pl.DataFrame({name: [10.0, 12.0, 11.0, 13.0] for name in PRICES})
    reader = Reader(source, df, inspect)
    try:
        result = reader.read()
        return sorted(reader.fields, key=lambda x: x["start"]) if inspect else result
    except (
        ValueError,
        TypeError,
        ArithmeticError,
        RecursionError,
        IndexError,
        pl.exceptions.PolarsError,
    ) as exc:
        raise ValueError(f"Line {reader.line} — {exc}") from None
