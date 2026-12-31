// Locate editable literals in the subset accepted by the local Pine interpreter.
// All source outside the exact edited token spans is preserved verbatim.
type Token = { text: string; start: number; end: number };
type Options = Record<string, string>;
export type PineField = Token & {
  label: string;
  group: string;
  options?: Options;
  min?: number;
  max?: number;
  step?: number;
};
const prices = ["open", "high", "low", "close", "hl2", "hlc3", "volume"];
const choices = (values: string[]) =>
  Object.fromEntries(values.map((v) => [v, v]));
const name = (s: string) =>
  s
    .replace(/_/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/^./, (c) => c.toUpperCase());
const numbers = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
const comparisons: Options = {
  ">": "Above",
  "<": "Below",
  ">=": "At or above",
  "<=": "At or below",
  "==": "Equal",
  "!=": "Not equal",
};
const crosses: Options = {
  "ta.crossover": "Crosses above",
  "ta.crossunder": "Crosses below",
  "ta.cross": "Crosses either way",
};
const literal = (s: string) => (/^["']/.test(s) ? s.slice(1, -1) : "");
function pineTokens(source: string) {
  const tokens: Token[] = [];
  for (const match of source.matchAll(
    /\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[A-Za-z_]\w*(?:\.\w+)*|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|>=|<=|==|!=|[^\s]/g,
  )) {
    if (!match[0].startsWith("//"))
      tokens.push({
        text: match[0],
        start: match.index,
        end: match.index + match[0].length,
      });
  }
  return tokens;
}

// Only used to explain one-sided scripts. Actual entries are evaluated in pine.py.
export function pineEntrySide(source: string) {
  const tokens = pineTokens(source);
  let long = false,
    short = false;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].text !== "strategy.entry" || tokens[i + 1]?.text !== "(")
      continue;
    let depth = 1;
    for (i += 2; i < tokens.length; i++) {
      const word = tokens[i].text;
      if (word === "(") depth++;
      if (word === ")" && --depth === 0) break;
      if (word === "strategy.long") long = true;
      if (word === "strategy.short") short = true;
    }
  }
  return long === short ? null : long ? "Long" : "Short";
}

export function pineFields(source: string) {
  const fields: PineField[] = [];
  const tokens = pineTokens(source);
  const occupied = new Set<number>();
  function add(
    group: string,
    label: string,
    t?: Token,
    options?: Options,
    limits: Partial<PineField> = {},
  ) {
    if (
      !t ||
      occupied.has(t.start) ||
      (options ? !Object.hasOwn(options, t.text) : !numbers.test(t.text))
    )
      return;
    occupied.add(t.start);
    fields.push({ ...t, label, group, options, ...limits });
  }
  const endIndex = new Map<number, number>(),
    stack: number[] = [];
  tokens.forEach((t, i) => {
    if (t.text === "(") stack.push(i);
    else if (t.text === ")" && stack.length) endIndex.set(stack.pop()!, i);
  });
  function argumentsAt(i: number) {
    const end = endIndex.get(i);
    const args: Token[][] = [];
    if (end === undefined) return args;
    let pos = i + 1;
    for (let j = pos; j <= end; j++) {
      if (tokens[j].text === "(") {
        j = endIndex.get(j) ?? end;
        continue;
      }
      if (j === end || tokens[j].text === ",") {
        args.push(tokens.slice(pos, j));
        pos = j + 1;
      }
    }
    return args;
  }
  const callAt = (i: number) => tokens[i + 1]?.text === "(";
  let skipUntil = -1;
  for (let i = 0; i < tokens.length; i++) {
    if (i <= skipUntil) continue;
    const t = tokens[i],
      fn = t.text,
      next = tokens[i + 1],
      prev = tokens[i - 1];
    const line = source.slice(
      source.lastIndexOf("\n", t.start - 1) + 1,
      t.start,
    );
    const variable = line.match(/^\s*(\w+)\s*=/)?.[1];
    const title = variable ? name(variable) : "";
    if (callAt(i)) {
      if (["strategy", "plot"].includes(fn)) {
        skipUntil = endIndex.get(i + 1) ?? i;
        continue;
      }
      const args = argumentsAt(i + 1);
      const arg = (idx: number, key: string) => {
        const a =
          args
            .find((v) => v[0]?.text === key && v[1]?.text === "=")
            ?.slice(2) ??
          (args[idx]?.[1]?.text === "=" ? [] : (args[idx] ?? []));
        if (
          a.length === 2 &&
          ["-", "+"].includes(a[0].text) &&
          numbers.test(a[1].text)
        )
          return { ...a[0], text: a[0].text + a[1].text, end: a[1].end };
        return a.length === 1 ? a[0] : undefined;
      };
      if (fn === "input" || fn.startsWith("input.")) {
        const value = arg(0, "defval"),
          label = literal(arg(1, "title")?.text ?? "") || title || "Input";
        const bound = (k: string) => {
          const v = arg(-1, k);
          return v && numbers.test(v.text) ? Number(v.text) : undefined;
        };
        if (value) {
          const options = prices.includes(value.text)
            ? choices(prices)
            : ["true", "false"].includes(value.text)
              ? { true: "On", false: "Off" }
              : undefined;
          add("Inputs", label, value, options, {
            min: bound("minval"),
            max: bound("maxval"),
            step: bound("step") ?? (fn === "input.int" ? 1 : undefined),
          });
          skipUntil = endIndex.get(i + 1) ?? i;
        }
      } else if (
        [
          "ta.ema",
          "ta.sma",
          "ta.bb",
          "ta.stdev",
          "ta.highest",
          "ta.lowest",
          "ta.rsi",
        ].includes(fn)
      ) {
        const prefix = title || fn.slice(3).toUpperCase();
        if (fn === "ta.ema" || fn === "ta.sma")
          add("Indicators", prefix + " average", t, {
            "ta.ema": "EMA",
            "ta.sma": "SMA",
          });
        add("Indicators", prefix + " source", arg(0, ""), choices(prices));
        add("Indicators", prefix + " period", arg(1, ""), undefined, {
          min: 1,
          max: 5000,
          step: 1,
        });
        if (fn === "ta.bb")
          add("Indicators", prefix + " deviations", arg(2, ""));
      } else if (Object.hasOwn(crosses, fn)) {
        const pair = args.map((a) => a.map((v) => v.text).join("")).join(" / ");
        const action = source
          .slice(t.end)
          .match(/^[^\n]*\n\s*strategy\.(entry|close_all|close)\s*\(/)?.[1];
        const caption =
          action === "entry" ? "Entry" : action ? "Exit" : "Cross";
        add("Conditions", title || caption + " · " + pair, t, crosses);
      } else if (fn === "strategy.entry") {
        add(
          "Orders",
          "Direction · order " + (arg(0, "id")?.text ?? ""),
          arg(1, "direction"),
          { "strategy.long": "Long", "strategy.short": "Short" },
        );
      }
    } else if (Object.hasOwn(comparisons, fn)) {
      const label = title || prev?.text || "Condition";
      add("Conditions", label + " comparison", t, comparisons);
      add("Conditions", label + " threshold", next);
    } else if (prev?.text === "=" && variable && /^\s*\w+\s*=\s*$/.test(line)) {
      const options = ["true", "false"].includes(fn)
        ? { true: "On", false: "Off" }
        : undefined;
      add("Inputs", title, t, options);
    } else if (prev?.text === "*" || prev?.text === "/") {
      add(
        "Indicators",
        (title || "Indicator") +
          (prev.text === "*" ? " multiplier" : " divisor"),
        t,
      );
    }
  }
  return fields.sort((a, b) => a.start - b.start);
}
export function applyFields(
  source: string,
  fields: PineField[],
  values: Record<number, string>,
) {
  let out = "",
    offset = 0;
  for (const f of fields) {
    if (!(f.start in values) || values[f.start] === f.text) continue;
    out += source.slice(offset, f.start) + values[f.start];
    offset = f.end;
  }
  return out + source.slice(offset);
}
