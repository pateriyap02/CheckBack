// Only run inputs live here. Strategy selection and the editor have their own state.
export type Side = "Both" | "Long" | "Short";
export type Filters = {
  direction: Side | null;
  window: [number, number] | null;
};
export type StockBucket = { name: string; symbols: string[] };
export type BucketSettings = StockBucket & {
  allocation: "per_stock" | "split";
};
export type BacktestSettings = {
  source: "Sample" | "Broker";
  symbol: string;
  bucket?: BucketSettings;
  begin: string;
  end: string;
  capital: number | "";
  pricing: string;
  cost: number | "";
  zero_cost: boolean;
  interval: number | null;
  overrides: Filters;
};

export const DAY = 1440;
const noOverrides = (): Filters => ({ direction: null, window: null });

export function initialBacktest(begin: string, end: string): BacktestSettings {
  return {
    symbol: "RELIANCE",
    begin,
    end,
    capital: 100000,
    interval: null,
    overrides: noOverrides(),
    zero_cost: false,
    cost: 0,
    pricing: "Flat ₹20 per order",
    source: "Sample",
  };
}

export function resetOverrides(settings: BacktestSettings): BacktestSettings {
  return { ...settings, interval: null, overrides: noOverrides() };
}

export function setTimeframe(
  settings: BacktestSettings,
  requested: number | null,
  defaultFrame: number,
): BacktestSettings {
  const interval = requested === defaultFrame ? null : requested;
  const daily = (interval ?? defaultFrame) === DAY;
  return {
    ...settings,
    interval,
    overrides: daily
      ? { ...settings.overrides, window: null }
      : settings.overrides,
  };
}

// Only strategy fields may enter either a strategy save or the rules snapshot.
// The strategy ID belongs in the save URL, never in the strategy rules.
const shared = ["name", "mode", "timeframe"] as const;
const builder = [
  ...shared,
  "direction",
  "period",
  "deviations",
  "body",
  "exit",
  "stop",
  "risk",
  "start",
  "last",
  "flat",
] as const;
export type BuilderField = (typeof builder)[number];

export function strategySnapshot(strategy: Readonly<Record<string, unknown>>) {
  const fields =
    strategy.mode === "Pine Script"
      ? [...shared, "pine"]
      : strategy.mode === "Python"
        ? [...shared, "python"]
        : builder;
  return Object.fromEntries(
    fields
      .filter((k) => Object.hasOwn(strategy, k))
      .map((k) => [k, strategy[k]]),
  );
}

export function runRequest(
  settings: BacktestSettings,
  strategy: Readonly<Record<string, unknown>>,
) {
  const { symbol, ...inputs } = structuredClone(settings);
  if (inputs.bucket)
    inputs.bucket.name = inputs.bucket.name.trim() || "My bucket";
  return {
    ...inputs,
    ...(inputs.bucket ? {} : { symbol }),
    cost: settings.zero_cost && !settings.cost ? 0 : settings.cost,
    rules: strategySnapshot(strategy),
  };
}

export function sameBucket(a?: BucketSettings, b?: BucketSettings) {
  if (!a || !b) return a === b;
  return (
    (a.name.trim() || "My bucket") === b.name &&
    a.allocation === b.allocation &&
    a.symbols.join() === b.symbols.join()
  );
}
