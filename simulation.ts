export const DEFAULT_SEED = 732941;
export const MAX_PATHS = 25000;
export const METHODS = {
  resample: "Resample trades",
  shuffle: "Shuffle order",
  block3: "Blocks of 3",
  block5: "Blocks of 5",
} as const;
export type Method = keyof typeof METHODS;
export const blockSize = (m: Method) =>
  m === "block3" ? 3 : m === "block5" ? 5 : 1;

export type Point = {
  trade: number;
  low: number;
  lower: number;
  median: number;
  upper: number;
  high: number;
  actual: number;
  gross: number;
  loss: number;
};
export type Simulation = {
  points: Point[];
  paths: number;
  seed: number;
  method: Method;
  loss: number;
  drawdown: number;
  samples: number[][];
  finals: Float64Array;
  drops: Float64Array;
  ranked: Uint32Array;
};

// Mix the batch seed and path index so any single path can be replayed
// independently, including after the user increases the number of paths.
function pathSeed(seed: number, path: number) {
  let s = (seed + Math.imul(path + 1, 0x9e3779b9)) | 0;
  s = Math.imul(s ^ (s >>> 16), 0x21f0aaad);
  s = Math.imul(s ^ (s >>> 15), 0x735a2d97);
  return s ^ (s >>> 15) || 1;
}

export function sampleOrder(
  n: number,
  method: Method,
  seed: number,
  path: number,
  order = new Uint32Array(n),
) {
  let s = pathSeed(seed, path);
  function pick(count: number) {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return Math.floor(((s >>> 0) * count) / 4294967296);
  }
  const size = blockSize(method);
  if (n <= size || !Object.hasOwn(METHODS, method))
    throw Error("Invalid sampling method for these trades");
  if (method === "shuffle") {
    // Inside-out Fisher–Yates. Every trade appears exactly once.
    for (let i = 0; i < n; i++) {
      const j = pick(i + 1);
      order[i] = order[j];
      order[j] = i;
    }
  } else if (size === 1) {
    for (let i = 0; i < n; i++) order[i] = pick(n);
  } else {
    for (let i = 0; i < n;) {
      const start = pick(n - size + 1);
      for (let j = 0; j < size && i < n; j++) order[i++] = start + j;
    }
  }
  return order;
}

export function simulate(
  pnl: number[],
  paths: number,
  seed = DEFAULT_SEED,
  grossPnl: number[] = pnl,
  method: Method = "resample",
): Simulation {
  if (
    pnl.length < 2 ||
    paths < 1 ||
    paths > MAX_PATHS ||
    !Number.isInteger(paths) ||
    !Number.isInteger(seed) ||
    grossPnl.length !== pnl.length ||
    !grossPnl.every(Number.isFinite) ||
    !pnl.every(Number.isFinite)
  )
    throw Error("Invalid simulation inputs");
  const amounts = Float64Array.from(pnl, (v) => Math.round(v * 100));
  const n = amounts.length;
  const steps = Math.min(240, n);
  const checkpoints = Array.from({ length: steps + 1 }, (_, k) =>
    Math.round((k * n) / steps),
  );
  // Only retain cross-sections for the chart, even for a five-year backtest.
  // All trades contribute to running peaks and drawdowns between checkpoints.
  const slices = checkpoints.map(() => new Float64Array(paths));
  const order = new Uint32Array(n);
  const drops = new Float64Array(paths);
  const finals = new Float64Array(paths);
  const samples: number[][] = [];
  for (let j = 0; j < paths; j++) {
    sampleOrder(n, method, seed, j, order);
    let total = 0,
      peak = 0,
      worst = 0,
      step = 1;
    for (let i = 0; i < n; i++) {
      total += amounts[order[i]];
      peak = Math.max(peak, total);
      worst = Math.max(worst, peak - total);
      if (i + 1 === checkpoints[step]) slices[step++][j] = total / 100;
    }
    finals[j] = total / 100;
    drops[j] = worst / 100;
    if (j < 100) samples.push(slices.map((s) => s[j]));
  }
  let actual = 0,
    gross = 0,
    i = 0;
  const q = (sorted: Float64Array, f: number) =>
    sorted[Math.ceil(f * paths) - 1];
  const points = checkpoints.map((trade, k) => {
    while (i < trade) {
      actual += amounts[i];
      gross += Math.round(grossPnl[i++] * 100);
    }
    const sorted = slices[k].sort();
    const firstNonLoss = sorted.findIndex((v) => v >= 0);
    return {
      trade,
      low: q(sorted, 0.05),
      lower: q(sorted, 0.25),
      median: q(sorted, 0.5),
      upper: q(sorted, 0.75),
      high: q(sorted, 0.95),
      actual: actual / 100,
      gross: gross / 100,
      loss: firstNonLoss === -1 ? 1 : firstNonLoss / paths,
    };
  });
  const ranked = Uint32Array.from(finals, (_, index) => index).sort(
    (a, b) => finals[a] - finals[b],
  );
  return {
    points,
    paths,
    method,
    seed,
    samples,
    finals,
    drops,
    ranked,
    loss: points[steps].loss,
    drawdown: q(drops.slice().sort(), 0.95),
  };
}

// Return the exact trade sequence and running net values for one chart line.
export function replay(pnl: number[], result: Simulation, index: number) {
  if (
    !Number.isInteger(index) ||
    index < 0 ||
    index >= result.paths ||
    pnl.length !== result.points.at(-1)?.trade
  )
    throw Error("Invalid path");
  const order = sampleOrder(pnl.length, result.method, result.seed, index);
  const net = new Float64Array(order.length + 1);
  const drawdown = new Float64Array(order.length + 1);
  let total = 0,
    peak = 0;
  for (let i = 0; i < order.length; i++) {
    total += Math.round(pnl[order[i]] * 100);
    peak = Math.max(peak, total);
    net[i + 1] = total / 100;
    drawdown[i + 1] = (peak - total) / 100;
  }
  return { order, net, drawdown, line: result.points.map((p) => net[p.trade]) };
}

export type Bin = { from: number; to: number; count: number };
// Bin edges use integer paise, including an edge at zero for mixed outcomes.
// Each interval is inclusive. Identical outcomes occupy one bin.
export function histogram(values: Float64Array): Bin[] {
  if (!values.length) return [];
  let min = Infinity,
    max = -Infinity;
  for (const v of values) {
    const p = Math.round(v * 100);
    min = Math.min(min, p);
    max = Math.max(max, p);
  }
  if (min === max)
    return [{ from: min / 100, to: max / 100, count: values.length }];
  const width = Math.ceil((max - min + 1) / 20);
  const origin = min < 0 && max >= 0 ? Math.floor(min / width) * width : min;
  const bins = Array.from(
    { length: Math.floor((max - origin) / width) + 1 },
    (_, i) => ({
      from: Math.max(min, origin + i * width) / 100,
      to: Math.min(max, origin + (i + 1) * width - 1) / 100,
      count: 0,
    }),
  );
  for (const v of values)
    bins[Math.floor((Math.round(v * 100) - origin) / width)].count++;
  return bins;
}
