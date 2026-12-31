// A CheckBack process that predates the bucket endpoint may still own an
// authenticated broker session. Keep it working until the next server restart.
import { byClose, closedPerformance } from "./performance";
import type { StockBucket, BucketSettings } from "./backtest-config";
import { requireCoverage, type Progress } from "./bucket-api";

type Saved = StockBucket & { id: string };
type Result = Record<string, any>;
const storageKey = "checkback.stockBuckets.v1";

export function localBuckets(): Saved[] {
  try {
    const rows = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    return Array.isArray(rows)
      ? rows.filter(
          (b) =>
            typeof b?.id === "string" &&
            b.id.startsWith("browser-") &&
            typeof b.name === "string" &&
            Array.isArray(b.symbols) &&
            b.symbols.every((s: unknown) => typeof s === "string"),
        )
      : [];
  } catch {
    return [];
  }
}

export function saveLocalBucket(
  id: string,
  bucket: StockBucket,
  remove: boolean,
) {
  const key = id || "browser-" + crypto.randomUUID();
  const rows = localBuckets().filter((b) => b.id !== key);
  if (!remove) {
    if (rows.some((b) => b.name.toLowerCase() === bucket.name.toLowerCase()))
      throw Error("A bucket with this name already exists.");
    rows.push({ id: key, ...bucket });
  }
  localStorage.setItem(storageKey, JSON.stringify(rows));
  return key;
}

// Store a complete run atomically, including chart blobs. A failed request
// never leaves separate single-stock entries in the user's run database.
function saveLocalRun(run: Result) {
  return new Promise<void>((resolve, reject) => {
    const req = indexedDB.open("checkback.bucketRuns", 1);
    const fail = () =>
      reject(
        Error(
          "Could not save this bucket in browser storage. Check available space.",
        ),
      );
    req.onerror = fail;
    req.onupgradeneeded = () => req.result.createObjectStore("runs");
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction("runs", "readwrite");
      tx.oncomplete = () => resolve();
      tx.onabort = fail;
      tx.objectStore("runs").put(run, run.chart_key);
      db.close();
    };
  });
}

function sumMoney(rows: Result[], field: string) {
  return rows.reduce((sum, row) => sum + Math.round(row[field] * 100), 0) / 100;
}
function totals(rows: Result[]) {
  return Object.fromEntries(
    Object.keys(rows[0]).map((k) => [k, sumMoney(rows, k)]),
  );
}

export async function sessionBucket(
  data: Result,
  preview: boolean,
  progress: (s: Progress) => void,
  signal: AbortSignal,
) {
  const { bucket, capital, ...settings } = data;
  const { symbols, allocation }: BucketSettings = bucket;
  if (!Number.isInteger(capital) || capital < 1 || capital > 1e10)
    throw Error("Enter whole rupees for capital.");
  const split = allocation === "split";
  const budget = split ? Math.floor(capital / symbols.length) : capital;
  if (!budget) throw Error("Allow at least one rupee per stock in the bucket.");
  if (!symbols.length || new Set(symbols).size !== symbols.length)
    throw Error("Choose unique stocks for the bucket.");
  const dates = new Set<string>();
  const trades: (Result & { pnl: number; exit: string; symbol: string })[] = [];
  const members: Result[] = [];
  const charts: Record<string, Blob> = {};
  let config;
  for (const [index, symbol] of symbols.entries()) {
    progress({ index: index + 1, symbol, total: symbols.length });
    const response = await fetch("/api/run?preview=true", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-CheckBack": "1" },
      body: JSON.stringify({ ...settings, capital: budget, symbol }),
      signal,
    });
    const single = await response.json();
    if (
      !response.ok ||
      !single?.bars?.length ||
      single.config.symbol !== symbol
    ) {
      throw Error(
        "Bucket stopped at " +
          symbol +
          ". " +
          (single?.detail || "No usable candle data.") +
          " No partial result was saved.",
      );
    }
    if (settings.source === "Broker") requireCoverage(single, symbol);
    const { config: singleConfig, bars, trades: rows, ...info } = single;
    if (!config) {
      config = { ...singleConfig, bucket, capital };
      delete config.symbol;
    }
    for (const [stamp] of bars) dates.add(stamp.slice(0, 10));
    // Keep full OHLCV out of the JS heap between stocks.
    charts[symbol] = new Blob([JSON.stringify(bars)], {
      type: "application/json",
    });
    members.push({
      ...info,
      symbol,
      candles: bars.length,
      count: rows.length,
      wins: rows.filter((t: Result) => t.pnl > 0).length,
    });
    for (const row of rows) trades.push({ ...row, symbol });
  }
  signal.throwIfAborted();
  trades.sort((a, b) =>
    a.exit === b.exit
      ? a.symbol === b.symbol
        ? 0
        : a.symbol < b.symbol
          ? -1
          : 1
      : a.exit < b.exit
        ? -1
        : 1,
  );
  const total = split ? capital : capital * symbols.length;
  const curve = closedPerformance(byClose(trades), total);
  const result = {
    config,
    members,
    trades,
    charts,
    chart_key: crypto.randomUUID(),
    capital_per_stock: budget,
    total_capital: total,
    days: dates.size,
    first: members.map((m) => m.coverage.first).sort()[0],
    dd: curve.curve[curve.worst.amount].amount,
    fees: totals(members.map((m) => m.fees)),
    direction_totals: Object.fromEntries(
      ["Long", "Short", "Both"].map((side) => [
        side,
        totals(members.map((m) => m.direction_totals[side])),
      ]),
    ),
    ...Object.fromEntries(
      ["gaps", "dropped", "candles", "gross", "net", "charges"].map((k) => [
        k,
        sumMoney(members, k),
      ]),
    ),
  };
  if (!preview) await saveLocalRun(result);
  return result;
}
