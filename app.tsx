import {
  DAY,
  initialBacktest,
  resetOverrides,
  runRequest,
  sameBucket,
  type BucketSettings,
  setTimeframe,
  strategySnapshot,
  type BacktestSettings,
  type BuilderField,
  type Filters,
  type Side,
} from "./backtest-config";
import Drawdown from "./Drawdown";
import {
  byClose,
  closedPerformance,
  money,
  type ClosedTrade,
} from "./performance";
import { chartTarget } from "./chart-target";
import { attachVolumeProfile, type Profile } from "./volume-profile";
import ScriptSettings from "./PineSettings";
import { pineEntrySide, type PineField } from "./pine-fields";
import pythonExample from "./examples/ema_cross.py?raw";
import { Allocation, BucketPicker } from "./BucketPicker";
import { BucketResults, StockBreakdown } from "./BucketResults";
import { localBuckets, saveLocalBucket, sessionBucket } from "./bucket-session";
import { runBucket, type Progress } from "./bucket-api";
import StockPicker from "./StockPicker";
import MonteCarlo from "./MonteCarlo";
import React, { useState as state, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import {
  createChart,
  CandlestickSeries,
  LineSeries,
  AreaSeries,
  createSeriesMarkers,
  UTCTimestamp,
} from "lightweight-charts";
import {
  ExternalLink,
  ArrowDownWideNarrow,
  Cable,
  SlidersHorizontal,
  Layers,
  Play,
  Plus,
  Pencil,
  ArrowUpRight,
  ArrowDownRight,
  Download,
  X,
  Activity,
  ChartCandlestick,
  ChartBar,
  ChartSpline,
  Moon,
  Sun,
  Upload,
  TrendingDown,
  ChevronRight,
  FlaskConical,
  Database,
  Settings2,
} from "lucide-react";
import "./style.css";

type Obj = Record<string, any>;
const chartViews = [
  { name: "Price", Icon: ChartCandlestick },
  { name: "Equity", Icon: ChartSpline },
  { name: "Drawdown", Icon: TrendingDown },
] as const;
type ChartView = (typeof chartViews)[number]["name"];
async function api(path: string, data?: Obj) {
  const r = await fetch(
    "/api/" + path,
    data
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CheckBack": "1" },
          body: JSON.stringify(data),
        }
      : {},
  );
  const v = await r.json().catch(() => null);
  if (!r.ok)
    throw Error(v?.detail || "Request failed. Check the local server.");
  return v;
}
const date = (n: number) =>
  new Date(Date.now() + 19800000 - n * 86400000).toISOString().slice(0, 10);
const time = (s: string) => (Date.parse(s + "Z") / 1000) as UTCTimestamp;
const short = (s: string) =>
  new Date(s + "Z").toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  });
const color = (n: number) => (n < 0 ? "red" : n > 0 ? "green" : "");
const hh = (m: number) =>
  [Math.floor(m / 60), m % 60].map((n) => String(n).padStart(2, "0")).join(":");
function Graph({
  res,
  equity,
  focus,
}: {
  res: Obj;
  equity: boolean;
  focus: { entry: string } | null;
}) {
  const el = useRef<HTMLDivElement>(null);
  const volumeLayer = useRef<ReturnType<typeof attachVolumeProfile> | null>(
    null,
  );
  const [profile, setProfile] = state<Profile | null>(null);
  const [profileRows, setProfileRows] = state(36);
  const [profileOn, setProfileOn] = state(true);
  const [picked, pick] = state<string>("");
  const [launching, launch] = state(false);
  const [notice, inform] = state("");
  const candle = React.useMemo(() => {
    const selected = picked || focus?.entry;
    const last = res.bars?.at(-1);
    return selected && last
      ? (res.bars.find((b: any[]) => b[0] === selected) ?? last)
      : last;
  }, [res.bars, picked, focus]);
  const close = candle?.[0] ?? res.first;
  const { symbol, interval = 5 } = res.config;
  const starts = res.coverage?.special_opens?.[close?.slice(0, 10)] as
    number[] | undefined;
  const opening = starts?.filter((m) => m < minutes(close.slice(11))).at(-1);
  const target = !equity && chartTarget(symbol, interval, close, opening);
  const jump = async () => {
    launch(true);
    inform("");
    try {
      await api("tradingview", { symbol, interval, close, opening });
    } catch (e: any) {
      inform(e.message);
    } finally {
      launch(false);
    }
  };
  useEffect(() => {
    pick("");
    inform("");
    const chart = createChart(el.current!, {
      autoSize: true,
      layout: { textColor: "#748093", fontSize: 11 },
      grid: {
        vertLines: { color: "#f3f5f8" },
        horzLines: { color: "#edf0f4" },
      },
      timeScale: {
        timeVisible: interval !== DAY,
        secondsVisible: false,
        lockVisibleTimeRangeOnResize: true,
        borderVisible: false,
      },
      rightPriceScale: { borderVisible: false },
      localization: { locale: "en-GB" },
    });
    const bars: any[][] = res.bars;
    if (equity) {
      const s = chart.addSeries(AreaSeries, {
        lineColor: "#008c78",
        topColor: "#14b79b42",
        bottomColor: "#14b79b03",
        lineWidth: 2,
      });
      let value = res.config.capital * 100;
      const points = new Map<UTCTimestamp, number>([
        [time(res.first ?? bars[0][0]), value / 100],
      ]);
      for (const t of res.trades) {
        value += Math.round(t.pnl * 100);
        points.set(time(t.exit), value / 100);
      }
      s.setData([...points].map(([time, value]) => ({ time, value })));
      chart.timeScale().fitContent();
    } else {
      const s = chart.addSeries(CandlestickSeries, {
        upColor: "#10a78a",
        downColor: "#ee6066",
        wickUpColor: "#10a78a",
        wickDownColor: "#ee6066",
        borderVisible: false,
      });
      s.setData(
        bars.map(([d, open, high, low, close]) => ({
          time: time(d),
          open,
          high,
          low,
          close,
        })),
      );
      for (const i of [5, 6, 7]) {
        if (i === 6 && res.config.rules.mode === "Moving average cross")
          continue;
        chart
          .addSeries(LineSeries, {
            color:
              i === 7
                ? "#df9423"
                : i === 6 && (res.config.rules.pine || res.config.rules.python)
                  ? "#078d89"
                  : "#8584ef",
            lineWidth: 1,
            priceLineVisible: false,
            lastValueVisible: false,
          })
          .setData(
            bars
              .filter((b) => b[i] != null)
              .map((b) => ({ time: time(b[0]), value: b[i] })),
          );
      }
      createSeriesMarkers(
        s,
        res.trades.flatMap((t: Obj) => {
          const long = t.side === "Long";
          return [
            {
              time: time(t.entry),
              position: long ? "belowBar" : "aboveBar",
              color: long ? "#008b72" : "#da474f",
              shape: long ? "arrowUp" : "arrowDown",
              text: t.side,
            },
            {
              time: time(t.exit_bar ?? t.exit),
              position: long ? "aboveBar" : "belowBar",
              color: "#40506a",
              shape: "circle",
              text: "Exit",
            },
          ];
        }),
      );
      chart.subscribeClick((event) => {
        if (typeof event.time === "number") {
          pick(new Date(event.time * 1000).toISOString().slice(0, 16));
          inform("");
        }
      });
      // Reserve the right quarter for the profile on the initial view.
      // Changing profile controls later must preserve the user's zoom and pan.
      const space = profileOn
        ? Math.ceil(Math.min(122, bars.length) * 0.36)
        : 3;
      const end = focus
        ? bars.findIndex((b) => b[0] === focus.entry) + 55
        : bars.length + 3;
      chart.timeScale().setVisibleLogicalRange({
        from: Math.max(-1, end - 125),
        to: focus ? Math.min(end, bars.length + space) : bars.length + space,
      });
      volumeLayer.current = attachVolumeProfile(chart, s, bars, setProfile);
    }
    return () => {
      volumeLayer.current?.remove();
      volumeLayer.current = null;
      chart.remove();
    };
  }, [res, equity, focus]);
  useEffect(() => {
    volumeLayer.current?.configure(profileOn ? profileRows : 0);
  }, [res, equity, focus, profileRows, profileOn]);
  return (
    <>
      {!equity && (
        <div className="profileBar">
          <button
            type="button"
            aria-pressed={profileOn}
            onClick={() => setProfileOn(!profileOn)}
          >
            <ChartBar /> Volume profile
          </button>
          {profileOn && (
            <>
              <select
                aria-label="Volume profile rows"
                value={profileRows}
                onChange={(e) => setProfileRows(Number(e.target.value))}
              >
                {[24, 36, 48, 64].map((n) => (
                  <option key={n} value={n}>
                    {n} rows
                  </option>
                ))}
              </select>
              {profile ? (
                <>
                  <span
                    className="profilePeak"
                    title={`Point of control · ${Math.round(profile.bins[profile.peak]).toLocaleString("en-IN")} estimated shares in the busiest band (${((100 * profile.bins[profile.peak]) / profile.volume).toFixed(1)}% of visible volume)`}
                  >
                    POC{" "}
                    <b>
                      {money(
                        profile.base + (profile.peak + 0.5) * profile.step,
                      )}
                    </b>
                  </span>
                  <span
                    className="profileArea"
                    title={`This price range contains ${((100 * profile.valueVolume) / profile.volume).toFixed(1)}% of estimated visible volume`}
                  >
                    70% value area{" "}
                    <b>
                      {money(profile.base + profile.lower * profile.step)}–
                      {money(profile.base + (profile.upper + 1) * profile.step)}
                    </b>
                  </span>
                  <span className="profileVolume">
                    Visible volume{" "}
                    <b>{profile.volume.toLocaleString("en-IN")}</b>
                  </span>
                  <small>
                    Estimated from {profile.last - profile.first + 1} visible
                    candles. Volume is spread evenly from low to high. Amber
                    marks the highest-volume price band.
                  </small>
                </>
              ) : (
                <span>No volume available for the visible candles.</span>
              )}
            </>
          )}
        </div>
      )}
      <div ref={el} className="chart" />
      {!equity && (
        <div className="ohlcv" role="group" aria-label="Selected candle OHLCV">
          {["Open", "High", "Low", "Close"].map((label, i) => (
            <span key={label}>
              {label} <b>{money(candle[i + 1])}</b>
            </span>
          ))}
          <span>
            Volume <b>{candle[8]?.toLocaleString("en-IN") ?? "—"}</b>
          </span>
        </div>
      )}
      {target && (
        <div className="tvBar">
          <div>
            <b>
              {target.open.replace("T", " ")}–{close.slice(11, 16)} IST
            </b>
            <p>Select a candle or trade. Opens in separate Chrome.</p>
          </div>
          <button
            type="button"
            onClick={jump}
            disabled={launching}
            title="Open this candle in a separate Chrome window"
          >
            <ExternalLink />
            {launching ? "Opening…" : "Open in TradingView"}
          </button>
          {notice && (
            <p className="warning" role="alert">
              {notice}{" "}
              <a href={target.url} target="_blank" rel="noopener noreferrer">
                Open chart manually
              </a>{" "}
              · Go to {target.open.replace("T", " ")} IST.
            </p>
          )}
        </div>
      )}
    </>
  );
}

function BucketPrice({
  run,
  symbol,
  focus,
}: {
  run: Obj;
  symbol: string;
  focus: { entry: string } | null;
}) {
  const [bars, setBars] = state<any[][]>();
  const [failure, setFailure] = state("");
  useEffect(() => {
    let active = true;
    const request: Promise<any[][]> = run.charts
      ? run.charts[symbol].text().then(JSON.parse)
      : api("run/" + run.chart_key + "/bars/" + encodeURIComponent(symbol));
    request
      .then((data) => {
        if (active) setBars(data);
      })
      .catch((e) => {
        if (active) setFailure(e.message);
      });
    return () => {
      active = false;
    };
  }, [run.chart_key, symbol]);
  const price = React.useMemo(
    () => ({
      bars,
      coverage: run.members.find((m: Obj) => m.symbol === symbol)?.coverage,
      config: { ...run.config, symbol },
      trades: run.trades.filter((t: Obj) => t.symbol === symbol),
    }),
    [bars, run, symbol],
  );
  if (failure)
    return (
      <p className="warning" role="alert">
        {failure}
      </p>
    );
  if (!bars) return <p role="status">Loading {symbol} candles…</p>;
  return <Graph res={price} equity={false} focus={focus} />;
}

const example = `//@version=6
strategy("EMA crossover", overlay=true)
fast = ta.ema(close, 9)
slow = ta.ema(close, 21)
plot(fast)
plot(slow)

if ta.crossover(fast, slow)
    strategy.entry("Long", strategy.long)
if ta.crossunder(fast, slow)
    strategy.close("Long")`;

const directionFor = (config?: Obj): Side =>
  config?.overrides?.direction ?? config?.rules?.direction ?? "Both";
const intervals = [
  1,
  2,
  3,
  5,
  10,
  15,
  20,
  30,
  45,
  60,
  75,
  90,
  120,
  180,
  240,
  DAY,
];
const intervalName = (n: number = 5) =>
  n === DAY ? "1 day" : n % 60 === 0 ? n / 60 + " hr" : n + " min";
const defaultFrame = (rules?: Obj): number => rules?.timeframe ?? 5;
const effectiveFrame = (config: Obj): number =>
  config.interval ?? defaultFrame(config.rules);
function defaultWindow(r: Obj, interval: number) {
  if (!r?.start) return allDay;
  const firstSignal =
    555 + (Math.floor((r.start - 555) / interval) + 1) * interval;
  return { from: hh(Math.min(firstSignal + interval, r.last)), to: hh(r.last) };
}
const durations = { "1W": 0, "1M": 1, "6M": 6, "1Y": 12, "3Y": 36, "5Y": 60 };
function durationStart(end: string, months: number) {
  const start = new Date(end + "T00:00:00Z");
  if (months === 0) {
    // Both dates are included in a run.
    start.setUTCDate(start.getUTCDate() - 6);
  } else {
    const day = start.getUTCDate();
    start.setUTCMonth(start.getUTCMonth() - months, 1);
    const lastDay = new Date(
      Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0),
    ).getUTCDate();
    start.setUTCDate(Math.min(day, lastDay));
  }
  return start.toISOString().slice(0, 10);
}
const minuteTimes = Array.from({ length: 376 }, (_, i) => hh(555 + i));
const fiveMinuteTimes = minuteTimes.filter((_, i) => i % 5 === 0);
const allDay = { from: "09:15", to: "15:30" };

function minutes(label: string) {
  const [h, m] = label.split(":").map(Number);
  return h * 60 + m;
}
function overrideLabel(config: Obj) {
  const f = config.overrides ?? {};
  return [
    effectiveFrame(config) !== defaultFrame(config.rules) &&
      intervalName(effectiveFrame(config)),
    f.direction &&
      (f.direction === "Both" ? "Both directions" : f.direction + " only"),
    f.window && f.window.map(hh).join("–") + " IST",
  ]
    .filter(Boolean)
    .join(" · ");
}

function coverageInfo(result: Obj) {
  const { coverage: data, config, bars, gaps, dropped } = result;
  const broker = config.source === "Broker";
  const count = (n: number) => n.toLocaleString("en-IN");
  const missing = data.no_data_weekdays;
  const candles = result.candles ?? bars.length;
  const insufficient = data.minimum_bars && candles < data.minimum_bars;
  const issue = (n: number, noun: string, action = "") =>
    n && count(n) + " " + noun + (n === 1 ? "" : "s") + action;
  const issues = [
    issue(data.excluded_volume, "negative-volume candle", " excluded"),
    issue(gaps, "intraday gap"),
    issue(dropped, "incomplete candle", " excluded"),
    issue(data.short_sessions, "shorter session"),
    issue(data.rejected_files, "invalid cache file", " ignored"),
    broker &&
      !data.verified &&
      (Date.parse(data.first.slice(0, 10)) - Date.parse(config.begin) >=
        7 * 86400000 ||
        Date.parse(config.end) - Date.parse(data.last.slice(0, 10)) >=
          7 * 86400000) &&
      "Available dates cover only part of the request",
  ].filter(Boolean);
  return { issues, insufficient, missing, broker, candles, count };
}

function BucketCoverage({ run }: { run: Obj }) {
  const [open, setOpen] = state(false);
  const config = run.config;
  const flagged = React.useMemo(
    () =>
      run.members.filter((m: Obj) => {
        const { issues, insufficient } = coverageInfo({ ...m, config });
        return issues.length || insufficient;
      }).length,
    [run],
  );
  return (
    <details
      className="bucketCoverage"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>
        Candle coverage by stock · {intervalName(config.interval)}
        {config.source === "Broker" &&
          run.members.every((m: Obj) => m.coverage.verified) && (
            <strong className="coverageOK">
              {" "}
              · {run.members.length}/{run.members.length} verified
            </strong>
          )}
        {!!flagged && (
          <span>
            {" "}
            · Check data for {flagged} {flagged === 1 ? "stock" : "stocks"}
          </span>
        )}
      </summary>
      {open && (
        <div>
          {run.members.map((m: Obj) => (
            <CandleCoverage key={m.symbol} result={{ ...m, config }} />
          ))}
        </div>
      )}
    </details>
  );
}

function CandleCoverage({ result }: { result: Obj }) {
  const { coverage: data, config } = result;
  const { issues, insufficient, missing, broker, candles, count } =
    coverageInfo(result);
  return (
    <div className="candleCoverage">
      <details>
        <summary>
          <b>
            {broker ? "Angel One" : "Simulated"} · {data.instrument}
          </b>
          {" · "}
          {count(candles)} candles · {intervalName(config.interval)} ·{" "}
          {result.days} {result.days === 1 ? "session" : "sessions"}
          {data.verified && <strong className="coverageOK"> · Complete</strong>}
        </summary>
        <p>
          Strategy <b>{config.rules.name}</b> · {config.begin} to {config.end}
        </p>
        <p>
          First and last candle closes · {data.first.replace("T", " ")} to{" "}
          {data.last.replace("T", " ")} IST
        </p>
        <p>
          {count(data.source_rows)}
          {data.verified && " of " + count(data.expected_rows)} source candles ·{" "}
          {intervalName(data.source_minutes)}
          {broker && (
            <>
              {" "}
              · {count(data.cached)} cached · {count(data.downloaded)}{" "}
              downloaded
            </>
          )}
        </p>
        {data.verified && (
          <>
            <p>
              {count(candles)} of {count(data.expected_candles)} expected
              candles at the selected timeframe.
            </p>
            {!!data.auction_sessions && (
              <p>
                Continuous trading ended at 15:15 IST on {data.auction_sessions}{" "}
                {data.auction_sessions === 1 ? "day" : "days"} before the
                closing auction.
              </p>
            )}
            {!!data.outside_session && (
              <p>
                Excluded {count(data.outside_session)} records outside
                continuous trading.
              </p>
            )}
            {!!data.exchange_holidays.length && (
              <p className="missingDates">
                NSE holidays · {data.exchange_holidays.join(", ")}
              </p>
            )}
            {!!data.evening_only.length && (
              <p>
                Evening sessions outside the intraday window ·{" "}
                {data.evening_only.join(", ")}
              </p>
            )}
            {!!data.recovered_sessions && (
              <p>Recovered {data.recovered_sessions} incomplete sessions.</p>
            )}
            {!!data.from_minutes && (
              <p>
                Built {count(data.from_minutes)} five-minute candles from
                complete one-minute data.
              </p>
            )}
          </>
        )}
        <p>
          Indicators use the selected candle size before entry filters are
          applied.
        </p>
        {broker && missing.length > 0 && (
          <p className="missingDates">
            Weekdays without candles ({missing.length}), including possible
            exchange holidays or dates before listing · {missing.join(", ")}
          </p>
        )}
      </details>
      {!!issues.length && (
        <p className="dataCaution">
          {issues.join(" · ")}.{" "}
          {data.verified
            ? "All expected candles were verified."
            : "Results use the available candles."}
        </p>
      )}
      {insufficient && (
        <p className="dataCaution">
          This strategy needs at least {data.minimum_bars} candles to form a
          signal and enter a trade. Select a longer range or a shorter
          timeframe.
        </p>
      )}
    </div>
  );
}

function App() {
  const [settings, showSettings] = state(false),
    [copy, setCopy] = state(false);
  const [scriptMode, setScriptMode] = state<"Python" | "Pine Script" | null>(
      null,
    ),
    [sources, writeSources] = state({ Python: "", "Pine Script": "" }),
    [pythonFields, setPythonFields] = state<PineField[]>([]),
    [checked, mark] = state("");
  const pythonMode = scriptMode === "Python";
  const source = scriptMode ? sources[scriptMode] : "";

  function paste(value: string, suggestedName?: string) {
    if (!scriptMode) return;
    writeSources((prev) => ({ ...prev, [scriptMode]: value }));
    error(value.length > 24000 ? "Script exceeds 24,000 characters." : "");
    mark("");
    const title = pythonMode
      ? suggestedName
      : value.match(/strategy\s*\(\s*(?:title\s*=\s*)?["']([^"']+)["']/)?.[1];
    if (title && !draft.name) edit({ ...draft, name: title.slice(0, 70) });
  }
  async function uploadPython(file: File) {
    if (!/\.py$/i.test(file.name))
      return error("Choose a Python file ending in .py.");
    if (file.size > 96000) return error("Script exceeds 24,000 characters.");
    wait(true);
    try {
      const content = new TextDecoder("utf-8", { fatal: true })
        .decode(await file.arrayBuffer())
        .replace(/\r\n?/g, "\n");
      if (!content.trim() || content.includes("\0"))
        return error("Choose a non-empty Python source file.");
      if (content.length > 24000)
        return error("Script exceeds 24,000 characters.");
      paste(
        content,
        file.name.slice(0, -3).replaceAll("_", " ").trim() || "Python strategy",
      );
    } catch {
      error(
        "Could not read this file. Save it as UTF-8 Python source and try again.",
      );
    } finally {
      wait(false);
    }
  }
  function downloadPython() {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(
      new Blob([source.trim() ? source : pythonExample], {
        type: "text/plain;charset=utf-8",
      }),
    );
    link.download = source.trim()
      ? (draft.name || "strategy").trim().replace(/[^\w-]+/g, "_") + ".py"
      : "ema_cross.py";
    link.click();
    URL.revokeObjectURL(link.href);
  }

  const [db, set] = state<Obj>({ strategies: [], stocks: [] }),
    [page, go] = state("Backtest"),
    [modal, open] = state(""),
    [draft, edit] = state<Obj>({}),
    [busy, wait] = state(false),
    [err, error] = state(""),
    [otp, code] = state("");
  const scriptData = {
    mode: scriptMode,
    name:
      draft.name?.trim() || (pythonMode ? "Python strategy" : "Pine strategy"),
    timeframe: defaultFrame(draft),
    ...(pythonMode ? { python: source } : { pine: source }),
  };
  function checkScript(data: Obj, openSettings = false) {
    task(async () => {
      const python = data.mode === "Python";
      const result = await api(
        python ? "check-python" : "check-pine",
        strategySnapshot(data),
      );
      if (python && openSettings) setPythonFields(result.fields);
      mark(python ? data.python : data.pine);
      if (openSettings) showSettings(true);
    });
  }
  const [strategyId, setStrategyId] = state("bb");
  const [stockPending, setStockPending] = state(false);
  const setup = useRef<HTMLFormElement>(null);
  const strategy = db.strategies.find((s: Obj) => s.id === strategyId);
  const [backtest, setBacktest] = state(() =>
      initialBacktest(date(30), date(1)),
    ),
    [order, sortBy] = state("recent"),
    [framesOpen, setFramesOpen] = state(true),
    [output, show] = state<Obj>(),
    [scope, setScope] = state(""),
    [priceStock, setPriceStock] = state(""),
    [bucketId, setBucketId] = state(""),
    [progress, setProgress] = state<Progress>(),
    [bucketError, setBucketError] = state(""),
    [chartView, setChartView] = state<ChartView>("Price"),
    [focus, zoom] = state<{ entry: string } | null>(null);
  const bucket = backtest.bucket;
  const previousBucket = useRef<BucketSettings | undefined>(undefined);
  // Keep intraday choices in this panel only. Daily runs never receive a time window.
  const previousIntraday = useRef<{
    frame: number;
    window: Filters["window"];
  } | null>(null);
  const executing = useRef<AbortController | null>(null);
  const isBucket = !!output?.members;
  const whole = isBucket && !scope;
  const res = React.useMemo(() => {
    if (!output?.members) return output;
    const stock = output.members.find((m: Obj) => m.symbol === scope);
    if (!stock)
      return {
        ...output,
        config: { ...output.config, capital: output.total_capital },
      };
    return {
      ...stock,
      first: stock.coverage.first,
      config: {
        ...output.config,
        symbol: scope,
        capital: output.capital_per_stock,
      },
      trades: output.trades.filter((t: Obj) => t.symbol === scope),
    };
  }, [output, scope]);
  function updateBucket(next: BucketSettings, id?: string) {
    if (id !== undefined) setBucketId(id);
    setBucketError("");
    change("bucket", next);
  }
  function switchUniverse(multiple: boolean) {
    if (!!bucket === multiple) return;
    if (bucket) previousBucket.current = bucket;
    error("");
    setStockPending(false);
    setBucketError("");
    change(
      "bucket",
      multiple
        ? (previousBucket.current ?? {
            name: "",
            symbols: [backtest.symbol],
            allocation: "per_stock",
          })
        : undefined,
    );
  }
  async function saveBucket(remove = false) {
    if (!bucket || busy) return;
    const name = bucket.name.trim() || "My bucket";
    setBucketError("");
    wait(true);
    try {
      const item = { name, symbols: bucket.symbols };
      const local = bucketId.startsWith("browser-");
      const id =
        db.sessionBuckets || (local && remove)
          ? saveLocalBucket(bucketId, item, remove)
          : await api(
              "buckets/" +
                (local ? "new" : bucketId || "new") +
                (remove ? "/remove" : ""),
              item,
            );
      if (local && !db.sessionBuckets && !remove)
        saveLocalBucket(bucketId, item, true);
      await refresh();
      updateBucket({ ...bucket, name: remove ? "" : name }, remove ? "" : id);
    } catch (e: any) {
      setBucketError(e.message);
    } finally {
      wait(false);
    }
  }
  function viewStock(symbol: string) {
    setScope(symbol);
    setPriceStock(symbol || output?.members?.[0]?.symbol || "");
    zoom(null);
    setChartView(symbol ? "Price" : "Equity");
  }
  async function execute(settings: BacktestSettings, preview: boolean) {
    const data = runRequest(settings, strategy);
    if (!settings.bucket)
      return api(preview ? "run?preview=true" : "run", data);
    const controller = new AbortController();
    executing.current = controller;
    setProgress({
      index: 1,
      total: settings.bucket.symbols.length,
      symbol: settings.bucket.symbols[0],
    });
    try {
      const runner = db.sessionBuckets ? sessionBucket : runBucket;
      return await runner(data, preview, setProgress, controller.signal);
    } catch (e: any) {
      if (settings.source === "Broker") show(undefined);
      if (controller.signal.aborted)
        throw Error(
          "Bucket request stopped. Any downloaded candles remain cached.",
        );
      throw e;
    } finally {
      executing.current = null;
      setProgress(undefined);
    }
  }
  const overrides: Filters = backtest.overrides;
  const selectedSide: Side =
    overrides.direction ?? strategy?.direction ?? "Both";
  const pineSide = React.useMemo(
    () => (strategy?.pine ? pineEntrySide(strategy.pine) : null),
    [strategy?.pine],
  );
  const limited = !!overrides.window;
  const strategyFrame = defaultFrame(strategy);
  const frame = backtest.interval ?? strategyFrame;
  const daily = frame === DAY;
  const range = overrides.window
    ? { from: hh(overrides.window[0]), to: hh(overrides.window[1]) }
    : defaultWindow(strategy, frame);
  const sessionTimes =
    frame < 5 || minutes(range.from) % 5 || minutes(range.to) % 5
      ? minuteTimes
      : fiveMinuteTimes;
  function applyFilters(changes: Partial<Filters>, restore = false) {
    if (!strategy || busy || !setup.current?.reportValidity() || stockPending)
      return;
    // Preview the current configuration, even if a strategy, date, cost or
    // timeframe has changed since the last successful run.
    if (restore) previousIntraday.current = null;
    const next = restore
      ? resetOverrides(backtest)
      : {
          ...backtest,
          overrides: { ...overrides, ...changes },
        };
    setBacktest(next);
    if (bucket && !bucket.symbols.length) return;
    task(async () => {
      const result = await execute(next, true);
      if (result.members) {
        if (!isBucket) setChartView("Equity");
        if (!bucket?.symbols.includes(priceStock))
          setPriceStock(result.members[0].symbol);
        if (!bucket?.symbols.includes(scope)) setScope("");
      } else setScope("");
      show(result);
      zoom(null);
    });
  }
  function chooseRange(from: string, to: string) {
    applyFilters({ window: [minutes(from), minutes(to)] });
  }
  const refresh = async () => {
    const d = await api("state");
    d.sessionBuckets = !Array.isArray(d.buckets);
    d.buckets = [...(d.buckets ?? []), ...localBuckets()];
    // Stored rules are flat, and only an editor draft should ever be writable.
    d.strategies.forEach(Object.freeze);
    set(d);
    return d;
  };
  async function task(f: () => Promise<any>) {
    wait(true);
    error("");
    try {
      await f();
    } catch (e: any) {
      error(e.message);
      refresh().catch(() => {});
    } finally {
      wait(false);
    }
  }
  useEffect(() => {
    task(async () => {
      const d = await refresh();
      const initial = d.strategies.find((s: Obj) => s.id === "bb");
      show(await api("run?preview=true", runRequest(backtest, initial)));
    });
  }, []);
  function selectStrategy(id: string) {
    previousIntraday.current = null;
    setStrategyId(id);
    setBacktest(resetOverrides);
  }
  function change<
    K extends Exclude<keyof BacktestSettings, "interval" | "overrides">,
  >(key: K, value: BacktestSettings[K]) {
    setBacktest((prev) => ({ ...prev, [key]: value }));
  }
  function changeTimeframe(minutes: number | null) {
    const next = setTimeframe(backtest, minutes, strategyFrame);
    const nextDaily = (next.interval ?? strategyFrame) === DAY;
    if (!daily && nextDaily) {
      previousIntraday.current = { frame, window: overrides.window };
    } else if (daily && !nextDaily && previousIntraday.current) {
      next.overrides = {
        ...next.overrides,
        window: previousIntraday.current.window,
      };
    }
    setBacktest(next);
  }
  function close() {
    open("");
    error("");
    code("");
  }
  function editor(s?: Obj) {
    showSettings(s?.mode === "Pine Script");
    setCopy(false);
    setScriptMode(
      s?.mode === "Pine Script" || s?.mode === "Python" ? s.mode : null,
    );
    writeSources({ "Pine Script": s?.pine || "", Python: s?.python || "" });
    mark("");
    edit(
      s
        ? structuredClone(s)
        : {
            ...strategySnapshot(db.strategies.find((s: Obj) => s.id === "bb")),
            timeframe: 5,
            id: "new",
            name: "",
            body: 0,
          },
    );
    open("Strategy");
    error("");
    if (s?.mode === "Python") checkScript(s, true);
  }
  function input(
    label: string,
    v: any,
    update: (v: any) => void,
    options?: string[],
    type = "number",
  ) {
    return (
      <label>
        {label}
        {options ? (
          <select value={v} onChange={(e) => update(e.target.value)}>
            {options.map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
        ) : (
          <input
            required
            step={type === "time" ? 300 : type === "number" ? "any" : undefined}
            max={type === "date" ? date(1) : undefined}
            type={type}
            value={type === "time" ? hh(v) : (v ?? "")}
            onChange={(e) => {
              let x = e.target.value;
              update(
                type === "number" && x
                  ? +x
                  : type === "time" && x
                    ? +x.slice(0, 2) * 60 + +x.slice(3)
                    : x,
              );
            }}
          />
        )}
      </label>
    );
  }
  const field = (
    label: string,
    key: "begin" | "end" | "capital" | "pricing" | "cost",
    opts?: string[],
    type?: string,
  ) => input(label, backtest[key], (value) => change(key, value), opts, type);
  const rule = (
    label: string,
    key: BuilderField,
    opts?: string[],
    type?: string,
  ) =>
    input(
      label,
      draft[key],
      (value) => edit({ ...draft, [key]: value }),
      opts,
      type,
    );
  const c = res?.config;
  const chartData =
    whole && chartView === "Price"
      ? (output?.members.find((m: Obj) => m.symbol === priceStock) ?? res)
      : res;
  const side = directionFor(c);
  const resultWindow: Filters["window"] = c?.overrides?.window ?? null;
  const filtersChanged =
    res &&
    (side !== selectedSide ||
      (c.overrides?.direction ?? null) !== overrides.direction ||
      resultWindow?.join() !== overrides.window?.join());
  const changed =
    res &&
    (stockPending ||
      effectiveFrame(res.config) !== frame ||
      filtersChanged ||
      !sameBucket(bucket, output?.config.bucket) ||
      Object.keys(backtest).some(
        (k) =>
          !["overrides", "interval", "bucket"].includes(k) &&
          !(k === "symbol" && bucket) &&
          !(k === "cost" && backtest.zero_cost) &&
          output?.config[k] !== backtest[k as keyof BacktestSettings],
      ));
  const dirty =
    changed ||
    (res &&
      Object.keys(res.config.rules).some(
        (k) => res.config.rules[k] !== strategy?.[k],
      ));
  const trades: (Obj & ClosedTrade)[] = res?.trades || [];
  const resultPineSide =
    !trades.length && c?.rules.pine ? pineEntrySide(c.rules.pine) : null;
  const longs = React.useMemo(
    () => trades.reduce((n, t) => n + Number(t.side === "Long"), 0),
    [trades],
  );
  const heldOvernight = React.useMemo(
    () =>
      c?.interval === DAY
        ? trades.reduce(
            (count, t) =>
              count + Number(t.exit.slice(0, 10) !== t.entry.slice(0, 10)),
            0,
          )
        : 0,
    [trades, c?.interval],
  );
  const perf = React.useMemo(
    () => closedPerformance(trades, c?.capital ?? 0),
    [trades, c?.capital],
  );
  const closes = React.useMemo(
    () => (whole ? byClose(trades) : trades),
    [whole, trades],
  );
  const drawdown = React.useMemo(
    () => (whole ? closedPerformance(closes, c.capital) : perf),
    [whole, closes, c?.capital, perf],
  );
  const { wins, reward, profitFactor } = perf;
  const logRows = React.useMemo(() => {
    const latest = [...trades].reverse();
    if (order === "recent") return latest;
    return latest.sort((a, b) =>
      order === "profit" ? b.pnl - a.pnl : a.pnl - b.pnl,
    );
  }, [trades, order]);
  const [logPage, setLogPage] = state(0);
  const rowsPerPage = 250;
  const paged = isBucket && logRows.length > rowsPerPage;
  const logStart = paged ? logPage * rowsPerPage : 0;
  const visibleRows = paged
    ? logRows.slice(logStart, logStart + rowsPerPage)
    : logRows;
  useEffect(() => {
    setLogPage(0);
    document.querySelector(".log .scroll")?.scrollTo(0, 0);
  }, [output, scope, order]);
  const view = (result: Obj) => {
    show(result);
    zoom(null);
    setScope("");
    setPriceStock(result.members?.[0]?.symbol || "");
    setChartView(result.members ? "Equity" : "Price");
    go("Backtest");
  };
  const download = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(
      new Blob(
        [
          [
            [
              ...(isBucket ? ["Symbol"] : []),
              "Entry close IST",
              "Exit close IST",
              "Side",
              "Entry price",
              "Exit price",
              "Quantity",
              "Net INR",
              "Reason",
              ...(res?.fees
                ? ["Gross INR", ...Object.keys(res.fees), "Total charges INR"]
                : []),
            ].join(","),
            ...(order === "recent" ? trades : logRows).map((t) =>
              [
                ...(isBucket ? [t.symbol] : []),
                t.entry,
                t.exit,
                t.side,
                t.price,
                t.fill,
                t.qty,
                t.pnl,
                t.reason,
                ...(t.fees
                  ? [
                      t.gross,
                      ...Object.keys(res?.fees).map((k) => t.fees[k]),
                      t.charges,
                    ]
                  : []),
              ].join(","),
            ),
          ].join("\n"),
        ],
        { type: "text/csv" },
      ),
    );
    a.download =
      (whole
        ? c.bucket.name.replace(/[^a-zA-Z0-9_-]+/g, "-") + "-bucket"
        : c.symbol) +
      "-" +
      c.source +
      "-" +
      (c.interval === DAY ? "1D" : (c.interval ?? 5) + "m") +
      (c.zero_cost ? "-zero-cost" : "") +
      (side === "Both" ? "" : "-" + side.toLowerCase()) +
      (resultWindow
        ? `-${resultWindow.map((m) => hh(m).replace(":", "")).join("-")}-IST`
        : "") +
      "-trades.csv";
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const warning = err && <p className="warning">{err}</p>;
  return (
    <>
      <header>
        <nav>
          <strong>
            <i>
              <Activity size={23} />
            </i>
            CheckBack
          </strong>
          <div className="tabs">
            {["Backtest", "Strategies"].map((p, i) => {
              const Icon = [ChartCandlestick, Layers][i];
              return (
                <button
                  className={page === p ? "active" : ""}
                  key={p}
                  onClick={() => {
                    go(p);
                    error("");
                  }}
                >
                  <Icon />
                  {p}
                </button>
              );
            })}
          </div>
          <button
            className="connect"
            onClick={() => {
              open("Broker");
              error("");
            }}
          >
            <Cable />
            {db.connected ? "Angel One connected" : "Connect broker"}
          </button>
        </nav>
      </header>
      <main>
        <div className="row title">
          <h1>{page === "Backtest" ? "Strategy backtest" : page}</h1>
          <button
            className="primary"
            disabled={!strategy || busy}
            onClick={() => editor()}
          >
            <Plus />
            New strategy
          </button>
        </div>
        {!modal && !bucket && warning}
        {page === "Strategies" ? (
          <div className="panel">
            {db.strategies.map((s: Obj) => (
              <div className="row item" key={s.id}>
                <div>
                  <b>{s.name}</b>
                  <p>
                    {s.mode === "Pine Script" || s.mode === "Python"
                      ? s.mode
                      : `${s.mode} · ${s.direction}${defaultFrame(s) === DAY ? "" : " · " + hh(s.start) + " – " + hh(s.last) + " IST"}`}
                    {" · "}
                    {intervalName(defaultFrame(s))} default
                  </p>
                </div>
                <button onClick={() => editor(s)}>
                  <Pencil />
                  Edit
                </button>
                <button
                  onClick={() => {
                    selectStrategy(s.id);
                    go("Backtest");
                  }}
                >
                  Use strategy
                  <ChevronRight />
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="workspace">
            <form
              ref={setup}
              className="panel setup"
              onSubmit={(e) => {
                e.preventDefault();
                if (
                  busy ||
                  stockPending ||
                  !strategy ||
                  (bucket && !bucket.symbols.length)
                )
                  return;
                task(async () => {
                  view(await execute(backtest, false));
                  if (bucket)
                    requestAnimationFrame(() =>
                      document
                        .getElementById("run-results")
                        ?.scrollIntoView({ block: "start" }),
                    );
                });
              }}
            >
              <h2>
                <SlidersHorizontal />
                Configuration
              </h2>
              <label>
                Strategy
                <div className="row">
                  <select
                    value={strategy?.id || ""}
                    onChange={(e) => selectStrategy(e.target.value)}
                  >
                    {db.strategies.map((s: Obj) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    title="Edit strategy"
                    disabled={!strategy}
                    onClick={() => editor(strategy)}
                  >
                    <Pencil />
                  </button>
                </div>
              </label>
              <div role="group" aria-label="Backtest settings">
                <div className="runScope">
                  <b>Backtest settings</b>
                  <p>Saved with each run. Strategy rules stay unchanged.</p>
                </div>
                <div className="frameControl">
                  Data source
                  <div className="switch" role="group" aria-label="Data source">
                    {(["Sample", "Broker"] as const).map((s, i) => (
                      <button
                        key={s}
                        type="button"
                        aria-pressed={backtest.source === s}
                        className={backtest.source === s ? "on" : ""}
                        onClick={() => change("source", s)}
                      >
                        {i ? <Database /> : <FlaskConical />}
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="frameControl universe">
                  Trade universe
                  <div
                    className="switch"
                    role="group"
                    aria-label="Trade universe"
                  >
                    <button
                      type="button"
                      disabled={busy}
                      className={!bucket ? "on" : ""}
                      aria-pressed={!bucket}
                      onClick={() => switchUniverse(false)}
                    >
                      Single stock
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      className={bucket ? "on" : ""}
                      aria-pressed={!!bucket}
                      onClick={() => switchUniverse(true)}
                    >
                      <Layers />
                      Bucket
                    </button>
                  </div>
                </div>
                {bucket ? (
                  <fieldset className="bucketFieldset" disabled={busy}>
                    <BucketPicker
                      stocks={db.stocks}
                      library={db.buckets ?? []}
                      sessionOnly={db.sessionBuckets}
                      bucket={bucket}
                      selectedId={bucketId}
                      update={updateBucket}
                      save={() => saveBucket()}
                      remove={() => saveBucket(true)}
                      busy={busy}
                      pending={stockPending}
                      onPending={setStockPending}
                    />
                    {bucketError && (
                      <p className="warning" role="alert">
                        {bucketError}
                      </p>
                    )}
                  </fieldset>
                ) : (
                  <StockPicker
                    stocks={db.stocks}
                    value={backtest.symbol}
                    onPending={setStockPending}
                    onSelect={(symbol) => change("symbol", symbol)}
                  />
                )}
                <div className="frameControl tradeMode">
                  Trade mode
                  <div className="switch" role="group" aria-label="Trade mode">
                    <button
                      type="button"
                      aria-pressed={!daily}
                      className={!daily ? "on" : ""}
                      disabled={busy || !strategy}
                      onClick={() =>
                        daily &&
                        changeTimeframe(
                          previousIntraday.current?.frame ??
                            (strategyFrame === DAY ? 5 : strategyFrame),
                        )
                      }
                    >
                      <Sun aria-hidden="true" />
                      Intraday
                    </button>
                    <button
                      type="button"
                      aria-pressed={daily}
                      className={daily ? "on" : ""}
                      disabled={busy || !strategy}
                      onClick={() => !daily && changeTimeframe(DAY)}
                    >
                      <Moon aria-hidden="true" />
                      Overnight
                    </button>
                  </div>
                  {daily && (
                    <p>
                      Uses 1-day candles. Entries fill at the next session’s
                      open. Strategy exits apply without intraday square-off.
                    </p>
                  )}
                </div>
                <div className="frameControl">
                  <button
                    type="button"
                    className="frameToggle"
                    aria-expanded={framesOpen}
                    aria-controls="candle-options"
                    aria-label={
                      framesOpen
                        ? "Collapse candle timeframe"
                        : "Expand candle timeframe"
                    }
                    aria-describedby="current-frame"
                    onClick={() => setFramesOpen((open) => !open)}
                  >
                    Candle timeframe
                    <span id="current-frame">
                      {frame === strategyFrame ? "Default" : "Override"} ·{" "}
                      {intervalName(frame)}
                    </span>
                    <ChevronRight aria-hidden="true" />
                  </button>
                  <div id="candle-options" hidden={!framesOpen}>
                    <div
                      className="switch frameGrid"
                      role="group"
                      aria-label="Candle timeframe"
                    >
                      <button
                        type="button"
                        className={frame === strategyFrame ? "on" : ""}
                        aria-pressed={frame === strategyFrame}
                        onClick={() => changeTimeframe(null)}
                      >
                        Strategy default · {intervalName(strategyFrame)}
                      </button>
                      {intervals.map((n) => (
                        <button
                          key={n}
                          type="button"
                          aria-pressed={frame !== strategyFrame && frame === n}
                          className={
                            frame !== strategyFrame && frame === n ? "on" : ""
                          }
                          onClick={() => changeTimeframe(n)}
                        >
                          {intervalName(n)}
                        </button>
                      ))}
                    </div>
                    {frame !== strategyFrame && (
                      <p className="frameOverride">
                        Backtest only · {intervalName(frame)}. Strategy stays at{" "}
                        {intervalName(strategyFrame)}.
                      </p>
                    )}
                    {!daily &&
                      (backtest.source === "Broker" ? (
                        <p>
                          Candles follow NSE trading hours for each stock and
                          date. The final candle may be shorter.
                        </p>
                      ) : 375 % frame !== 0 ? (
                        <p>
                          From 09:15 IST. The last candle runs from{" "}
                          {hh(930 - (375 % frame))} to 15:30.
                        </p>
                      ) : null)}
                  </div>
                </div>
                <div className="pair">
                  {field("From", "begin", undefined, "date")}
                  {field("To", "end", undefined, "date")}
                </div>
                <div
                  className="ranges"
                  role="group"
                  aria-label="Duration presets"
                >
                  {Object.entries(durations).map(([label, months]) => (
                    <button
                      type="button"
                      key={label}
                      aria-pressed={
                        !!backtest.end &&
                        backtest.begin === durationStart(backtest.end, months)
                      }
                      onClick={() => {
                        const end = backtest.end || date(1);
                        setBacktest({
                          ...backtest,
                          begin: durationStart(end, months),
                          end,
                        });
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="frameControl directionControl">
                  Trade direction
                  <div
                    className="switch"
                    role="group"
                    aria-label="Filter trades by direction"
                  >
                    {(["Both", "Long", "Short"] as const).map((value) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={selectedSide === value}
                        className={selectedSide === value ? "on" : ""}
                        disabled={busy || !strategy}
                        onClick={() => applyFilters({ direction: value })}
                      >
                        {value === "Both" ? "Both" : value + " only"}
                      </button>
                    ))}
                  </div>
                  {pineSide && (
                    <p>
                      This Pine script only opens {pineSide.toLowerCase()}{" "}
                      positions.
                      {selectedSide !== "Both" &&
                        selectedSide !== pineSide &&
                        ` There are no ${selectedSide.toLowerCase()} entries to show.`}
                    </p>
                  )}
                </div>
                {!daily && (
                  <div
                    className="entryFilter"
                    role="group"
                    aria-label="Entry time filter"
                  >
                    <div className="row">
                      <b>Entry time · IST</b>
                      <button
                        type="button"
                        disabled={
                          busy ||
                          !strategy ||
                          (limited &&
                            range.from === allDay.from &&
                            range.to === allDay.to)
                        }
                        onClick={() => chooseRange(allDay.from, allDay.to)}
                      >
                        All day
                      </button>
                    </div>
                    <div className="row">
                      <select
                        disabled={busy || !strategy}
                        aria-label="Entry time from (IST)"
                        value={range.from}
                        onChange={(e) =>
                          chooseRange(
                            e.target.value,
                            e.target.value > range.to
                              ? e.target.value
                              : range.to,
                          )
                        }
                      >
                        {sessionTimes.map((t) => (
                          <option key={t}>{t}</option>
                        ))}
                      </select>
                      <span>to</span>
                      <select
                        disabled={busy || !strategy}
                        aria-label="Entry time to (IST)"
                        value={range.to}
                        onChange={(e) =>
                          chooseRange(
                            e.target.value < range.from
                              ? e.target.value
                              : range.from,
                            e.target.value,
                          )
                        }
                      >
                        {sessionTimes.map((t) => (
                          <option key={t}>{t}</option>
                        ))}
                      </select>
                    </div>
                    <p>
                      {!limited &&
                      strategy?.start &&
                      555 +
                        (Math.floor((strategy.start - 555) / frame) + 2) *
                          frame >
                        strategy.last
                        ? "No eligible fill candle fits the strategy’s hours. Select All day to override them for this run."
                        : limited
                          ? "Override · Both candle close times included."
                          : "Using strategy entry times."}
                    </p>
                    {limited && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => applyFilters({ window: null })}
                      >
                        Use strategy times
                      </button>
                    )}
                  </div>
                )}
                {bucket && (
                  <Allocation
                    bucket={bucket}
                    capital={backtest.capital}
                    update={updateBucket}
                  />
                )}
                {field(
                  !bucket
                    ? "Capital per trade (₹)"
                    : bucket.allocation === "split"
                      ? "Total bucket capital (₹)"
                      : "Capital per stock (₹)",
                  "capital",
                )}
                <label className="confirm noCost">
                  <input
                    type="checkbox"
                    checked={backtest.zero_cost}
                    onChange={(e) => change("zero_cost", e.target.checked)}
                  />
                  Assume zero brokerage and taxes
                </label>
                {backtest.zero_cost ? (
                  <p className="feehelp">
                    All fees, taxes and extra costs are excluded.
                  </p>
                ) : (
                  <>
                    {field("Brokerage", "pricing", [
                      "Flat ₹20 per order",
                      "Zerodha intraday",
                      "Custom bps only",
                    ])}
                    <p className="feehelp">
                      {backtest.pricing === "Custom bps only"
                        ? "Only the basis points below apply."
                        : (backtest.pricing === "Zerodha intraday"
                            ? "Lower of ₹20 or 0.03% per order."
                            : "₹40 per round trip.") +
                          " NSE fees and taxes included."}
                    </p>
                    {field(
                      backtest.pricing === "Custom bps only"
                        ? "Costs per side (bps)"
                        : "Extra costs per side (bps)",
                      "cost",
                    )}
                  </>
                )}
                {daily && !backtest.zero_cost && (
                  <p className="notice">
                    Daily runs use the selected cost model. Delivery and
                    overnight fees are not included.
                  </p>
                )}
              </div>
              <button
                className="primary run"
                disabled={
                  busy || !strategy || (bucket && !bucket.symbols.length)
                }
              >
                <Play fill="currentColor" />
                {busy ? "Working…" : bucket ? "Run bucket" : "Run backtest"}
              </button>
              {progress && (
                <div className="bucketProgress" role="status">
                  <progress value={progress.index - 1} max={progress.total} />
                  <div className="row">
                    <span>
                      {progress.symbol} · {progress.index} of {progress.total}
                    </span>
                    <button
                      type="button"
                      onClick={() => executing.current?.abort()}
                    >
                      Stop
                    </button>
                  </div>
                </div>
              )}
              {bucket && !modal && err && (
                <p role="alert" className="warning">
                  {err}
                </p>
              )}
              <small>
                {backtest.source === "Sample"
                  ? "Simulated prices for testing only."
                  : "Checks each session and fetches missing data from Angel One. Incomplete history stops the run."}
              </small>
            </form>
            {res ? (
              <section
                id="run-results"
                className={dirty ? "pendingFilters" : undefined}
              >
                {dirty && (
                  <p className="notice" role="status">
                    {stockPending ? (
                      "Select a matching NSE stock before running the backtest."
                    ) : (
                      <>
                        <b>
                          {bucket
                            ? (bucket.name.trim() || "My bucket") +
                              " · " +
                              bucket.symbols.length +
                              " stocks"
                            : backtest.symbol}{" "}
                          · {intervalName(frame)} ·{" "}
                          {backtest.source === "Broker"
                            ? "Angel One"
                            : "Simulated"}
                        </b>{" "}
                        {progress
                          ? "Running " +
                            progress.symbol +
                            " · " +
                            progress.index +
                            " of " +
                            progress.total
                          : busy
                            ? "Updating results…"
                            : "Run the backtest to see results for these settings."}
                      </>
                    )}
                  </p>
                )}
                <div className="panel performance">
                  <div className="row filterBar">
                    <h2>
                      {isBucket
                        ? whole
                          ? "Bucket results"
                          : scope + " results"
                        : "Results"}
                    </h2>
                    {c.interval === DAY && (
                      <span className="overnightCount">
                        <Moon aria-hidden="true" />
                        {trades.length
                          ? `1 day · ${heldOvernight} of ${trades.length} held overnight`
                          : "Overnight · 1 day"}
                      </span>
                    )}
                    <p className="sideCounts" aria-live="polite">
                      Long {longs} · Short {trades.length - longs}
                    </p>
                  </div>
                  {isBucket && (
                    <BucketResults
                      run={output!}
                      scope={scope}
                      onScope={viewStock}
                    />
                  )}
                  {res.coverage && <CandleCoverage result={res} />}
                  {overrideLabel(c) && (
                    <div className="row overrideNote">
                      <span>Backtest override · {overrideLabel(c)}</span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => applyFilters({}, true)}
                      >
                        Restore strategy defaults
                      </button>
                    </div>
                  )}
                  <div className="stats" aria-live="polite">
                    {[
                      ["Net P&L", money(res.net), color(res.net)],
                      [
                        "Win rate",
                        trades.length
                          ? ((100 * wins) / trades.length).toFixed(1) + "%"
                          : "—",
                        "",
                      ],
                      ["Max drawdown", money(res.dd), res.dd ? "red" : ""],
                      ["Total trades", trades.length, ""],
                      [
                        "Risk / reward",
                        reward === null ? "—" : "1 : " + reward.toFixed(2),
                        "",
                      ],
                      [
                        "Profit factor",
                        profitFactor === null
                          ? "—"
                          : profitFactor === Infinity
                            ? "∞"
                            : profitFactor.toFixed(2),
                        "",
                      ],
                    ].map(([k, v, cl]) => (
                      <div key={k}>
                        <span>{k}</span>
                        <strong className={String(cl)}>{v}</strong>
                      </div>
                    ))}
                  </div>
                  {whole && (
                    <>
                      <StockBreakdown
                        members={output!.members}
                        onScope={viewStock}
                      />
                      <BucketCoverage run={output!} />
                    </>
                  )}
                  {res.direction_totals &&
                    (side === "Both" || c.overrides?.direction) && (
                      <details className="metricHelp sideAudit">
                        <summary>Compare long and short totals</summary>
                        <div className="auditRows">
                          {["Long", "Short", "Both"].map((label) => {
                            const row = res.direction_totals[label];
                            return (
                              <div
                                key={label}
                                className={label === side ? "selected" : ""}
                              >
                                <b>{label}</b>
                                <span>{row.count} trades</span>
                                <span>Gross {money(row.gross)}</span>
                                <span>Charges {money(row.charges)}</span>
                                <b className={color(row.net)}>
                                  Net {money(row.net)}
                                </b>
                              </div>
                            );
                          })}
                        </div>
                        <p>
                          Each side keeps its fills and charges from Both. The
                          two rows add up to the combined result for these
                          settings.
                        </p>
                      </details>
                    )}
                  <details className="metricHelp">
                    <summary>How the ratios are calculated</summary>
                    <p>
                      Realized risk / reward compares the average loss (
                      {perf.averageLoss === null
                        ? "—"
                        : money(perf.averageLoss)}
                      ) with the average win (
                      {perf.averageWin === null ? "—" : money(perf.averageWin)}
                      ). The loss is scaled to 1. Both wins and losses are
                      needed.
                    </p>
                    <p>
                      Profit factor divides total winnings ({money(perf.gains)})
                      by total losses ({money(perf.lossesTotal)}). Wins without
                      losses show ∞. A dash means there is no ratio to
                      calculate.
                    </p>
                    <p>
                      Both ratios use closed trades after costs and exclude
                      break-even trades. Drawdown shows the drop from the
                      highest equity reached, starting at {money(c.capital)}.
                      Percentages use that running peak.{" "}
                      {whole &&
                        "Exits at the same time are combined before measuring bucket drawdown."}
                    </p>
                  </details>
                </div>
                {res.fees ? (
                  <details className="panel fees">
                    <summary>
                      Gross P&amp;L <b>{money(res.gross)}</b> &nbsp; · &nbsp;
                      Charges <b>{money(res.charges)}</b>
                    </summary>
                    <div>
                      {Object.entries(res.fees).map(([label, value]) => (
                        <span key={label}>
                          {label}
                          <b>{money(Number(value))}</b>
                        </span>
                      ))}
                    </div>
                    <p>
                      {c.zero_cost
                        ? "Zero brokerage, taxes and fees"
                        : c.pricing}{" "}
                      · {trades.length * 2} executed orders
                      {!c.zero_cost && " · " + c.cost + " extra bps per side"}
                    </p>
                    {whole && !c.zero_cost && (
                      <p>
                        Charges are calculated separately for each stock, then
                        added across the bucket.
                      </p>
                    )}
                    {!c.zero_cost && c.pricing !== "Custom bps only" && (
                      <p>
                        Estimated using one{" "}
                        <a
                          href="https://zerodha.com/charges/"
                          target="_blank"
                          rel="noreferrer"
                        >
                          NSE intraday rate schedule
                        </a>{" "}
                        for all dates. Daily rounding may differ from contract
                        notes.
                      </p>
                    )}
                  </details>
                ) : (
                  <p>
                    Saved with the previous custom costs of {c.cost} bps per
                    side.
                  </p>
                )}
                <div className="panel plot" id="plot">
                  <div className="row">
                    <h2>
                      {whole
                        ? chartView === "Price"
                          ? priceStock
                          : c.bucket.name
                        : c.symbol}{" "}
                      <span>· {intervalName(c.interval)}</span>
                    </h2>
                    <em>{c.source === "Sample" ? "Simulated" : "Angel One"}</em>
                    <div
                      className="switch chartViews"
                      role="group"
                      aria-label="Chart view"
                    >
                      {chartViews.map(({ name, Icon }) => (
                        <button
                          key={name}
                          type="button"
                          aria-pressed={chartView === name}
                          className={chartView === name ? "on" : ""}
                          onClick={() => {
                            setChartView(name);
                            zoom(null);
                          }}
                        >
                          <Icon />
                          {name}
                        </button>
                      ))}
                    </div>
                  </div>
                  <p>
                    {c.rules.name} &nbsp;·&nbsp; {c.begin} — {c.end}{" "}
                    &nbsp;·&nbsp; {chartData.days} sessions{" "}
                    {chartData.dropped > 0 &&
                      " · " +
                        chartData.dropped +
                        " incomplete candles excluded"}
                    {chartData.gaps > 0
                      ? " · " + chartData.gaps + " data gaps"
                      : ""}
                  </p>
                  {whole && chartView === "Price" && (
                    <label className="priceStock">
                      Price chart for
                      <select
                        aria-label="Price chart for"
                        value={priceStock}
                        onChange={(e) => {
                          setPriceStock(e.target.value);
                          zoom(null);
                        }}
                      >
                        {c.bucket.symbols.map((stock: string) => (
                          <option key={stock}>{stock}</option>
                        ))}
                      </select>
                      <span>Results still cover the whole bucket.</span>
                    </label>
                  )}
                  {chartView === "Drawdown" ? (
                    <Drawdown
                      trades={closes}
                      performance={drawdown}
                      grouped={whole}
                    />
                  ) : (
                    <>
                      <div className="legend">
                        {chartView === "Equity" ? (
                          "Equity after closed trades"
                        ) : c.rules.mode === "Pine Script" ||
                          c.rules.mode === "Python" ? (
                          c.rules.mode +
                          (c.interval === DAY ? " · Daily" : " · Intraday")
                        ) : (
                          <>
                            <span>
                              {c.rules.mode === "Bollinger breakout"
                                ? "BB (" +
                                  c.rules.period +
                                  ", " +
                                  c.rules.deviations +
                                  ")"
                                : c.rules.mode + " (" + c.rules.period + ")"}
                            </span>
                            <span>SMA {c.rules.exit}</span>
                          </>
                        )}
                        <small>IST · INR</small>
                      </div>
                      {isBucket && chartView === "Price" ? (
                        <BucketPrice
                          key={output!.chart_key + priceStock}
                          run={output!}
                          symbol={priceStock}
                          focus={focus}
                        />
                      ) : (
                        <Graph
                          res={res}
                          equity={chartView === "Equity"}
                          focus={focus}
                        />
                      )}
                    </>
                  )}
                </div>
                <MonteCarlo
                  scope={
                    isBucket
                      ? scope || c.bucket.name + " · Whole bucket"
                      : undefined
                  }
                  trades={trades}
                  side={side}
                  timeRange={
                    resultWindow
                      ? `${resultWindow.map(hh).join("–")} IST`
                      : undefined
                  }
                />
                <div className="panel log">
                  <div className="row">
                    <h2>
                      Trade log
                      {isBucket && (whole ? " · Whole bucket" : " · " + scope)}
                    </h2>
                    <span>{trades.length}</span>
                    <div className="sortLog">
                      <ArrowDownWideNarrow />
                      <select
                        aria-label="Sort trade log"
                        value={order}
                        onChange={(e) => {
                          sortBy(e.target.value);
                        }}
                      >
                        <option value="recent">Latest first</option>
                        <option value="profit">Highest profit</option>
                        <option value="loss">Highest loss</option>
                      </select>
                    </div>
                    <button onClick={download} disabled={!trades.length}>
                      <Download />
                      Export CSV
                    </button>
                  </div>
                  <div className="scroll">
                    <table>
                      <thead>
                        <tr>
                          {[
                            ...(isBucket ? ["Stock"] : []),
                            "Side",
                            "Entry (IST)",
                            "Entry ₹",
                            "Exit (IST)",
                            "Exit ₹",
                            "Qty",
                            "Exit reason",
                            ...(res.fees ? ["Charges"] : []),
                            "Net P&L",
                          ].map((x) => (
                            <th
                              key={x}
                              aria-sort={
                                x !== "Net P&L" || order === "recent"
                                  ? undefined
                                  : order === "profit"
                                    ? "descending"
                                    : "ascending"
                              }
                            >
                              {x}
                              {x === "Net P&L" &&
                                order !== "recent" &&
                                (order === "profit" ? " ↓" : " ↑")}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {visibleRows.map((t) => (
                          <tr
                            key={(t.symbol ?? "") + t.entry}
                            onClick={() => {
                              if (t.symbol) setPriceStock(t.symbol);
                              setChartView("Price");
                              zoom({ entry: t.entry });
                              document
                                .getElementById("plot")
                                ?.scrollIntoView({ behavior: "smooth" });
                            }}
                          >
                            {isBucket && (
                              <td>
                                <b>{t.symbol}</b>
                              </td>
                            )}
                            <td className={t.side === "Long" ? "green" : "red"}>
                              {t.side === "Long" ? (
                                <ArrowUpRight />
                              ) : (
                                <ArrowDownRight />
                              )}
                              {t.side}
                            </td>
                            <td>
                              {c.interval === DAY
                                ? t.entry.slice(0, 10)
                                : short(t.entry)}
                            </td>
                            <td>{t.price.toFixed(2)}</td>
                            <td>
                              {c.interval === DAY
                                ? t.exit.slice(0, 10)
                                : short(t.exit)}
                            </td>
                            <td>{t.fill.toFixed(2)}</td>
                            <td>{t.qty}</td>
                            <td>{t.reason}</td>
                            {t.fees && (
                              <td
                                title={Object.entries(t.fees)
                                  .map(([k, v]) => k + " " + money(Number(v)))
                                  .join("\n")}
                              >
                                {money(t.charges)}
                              </td>
                            )}
                            <td className={color(t.pnl)}>{money(t.pnl)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {paged && (
                    <div className="row logPager">
                      <span>
                        {logStart + 1}–{logStart + visibleRows.length} of{" "}
                        {logRows.length} trades
                      </span>
                      {[-1, 1].map((step) => (
                        <button
                          type="button"
                          key={step}
                          disabled={
                            step === -1
                              ? !logPage
                              : logStart + visibleRows.length >= logRows.length
                          }
                          onClick={() => {
                            setLogPage(logPage + step);
                            document
                              .querySelector(".log .scroll")
                              ?.scrollTo(0, 0);
                          }}
                        >
                          {step === -1 ? "Previous" : "Next"}
                        </button>
                      ))}
                    </div>
                  )}
                  {!trades.length && (
                    <p>
                      {resultPineSide &&
                      side !== "Both" &&
                      side !== resultPineSide
                        ? `This Pine script has no ${side.toLowerCase()} entry command. Select Both to see its available trades.`
                        : resultWindow
                          ? "No matching entries. Try a wider window or restore strategy defaults."
                          : side === "Both"
                            ? "No trades. Check the range, indicator warm-up and capital."
                            : `No ${side.toLowerCase()} trades in this run. Select Both to see all trades.`}
                    </p>
                  )}
                </div>
                <p>
                  {c.interval === DAY
                    ? "Daily signals fill at the next session’s open. Positions can stay open overnight. Any remaining position closes at the final available close. "
                    : "Times label candle closes. Entries use the next bar’s open. Timed exits use the scheduled close within a candle. "}{" "}
                  Drawdown uses closed trades. Charts by{" "}
                  <a
                    href="https://www.tradingview.com/"
                    target="_blank"
                    rel="noreferrer"
                  >
                    TradingView
                  </a>
                  .
                </p>
              </section>
            ) : (
              <p>Preparing the workspace…</p>
            )}
          </div>
        )}
      </main>
      {modal && (
        <div className="shade">
          <form
            className={
              "panel dialog" +
              (modal === "Strategy" && scriptMode ? " pine" : "")
            }
            onSubmit={(e) => {
              e.preventDefault();
              task(async () => {
                if (modal === "Broker") {
                  await api(
                    "session",
                    db.connected ? { disconnect: true } : { otp },
                  );
                  await refresh();
                  if (!db.connected) change("source", "Broker");
                } else {
                  const id = await api(
                    "strategy/" + (scriptMode && copy ? "new" : draft.id),
                    strategySnapshot(
                      scriptMode
                        ? {
                            ...scriptData,
                            name:
                              copy &&
                              draft.name.trim() ===
                                db.strategies.find(
                                  (s: Obj) => s.id === draft.id,
                                )?.name
                                ? draft.name.trim().slice(0, 63) + " (copy)"
                                : scriptData.name,
                          }
                        : draft,
                    ),
                  );
                  await refresh();
                  selectStrategy(id);
                }
                close();
              });
            }}
          >
            <div className="row">
              <h2>
                <Settings2 />
                {modal === "Broker"
                  ? "Angel One SmartAPI"
                  : draft.id === "new"
                    ? "New strategy"
                    : "Edit strategy"}
              </h2>
              <button type="button" disabled={busy} onClick={close}>
                <X />
              </button>
            </div>
            {modal === "Broker" ? (
              <>
                <p>
                  {db.connected
                    ? "Disconnect to clear the local session. Cached candles stay on this Mac."
                    : db.ready
                      ? "Angel One credentials found in environment variables. Continue only if these are your credentials. Sign-in uses ipify to detect your public IP. This app requests historical data only."
                      : "Set ANGELONE_API_KEY, ANGELONE_USER_ID and ANGELONE_PIN (see .env.example)."}
                </p>
                {!db.connected && (
                  <>
                    <label>
                      Authenticator code
                      <input
                        type="password"
                        required
                        pattern="[0-9]{6}"
                        maxLength={6}
                        autoComplete="off"
                        inputMode="numeric"
                        value={otp}
                        onChange={(e) => code(e.target.value)}
                      />
                    </label>
                    <label className="confirm">
                      <input type="checkbox" required />I confirm this file is
                      for Angel One.
                    </label>
                  </>
                )}
              </>
            ) : (
              <>
                {draft.id === "new" && (
                  <div
                    className="switch importTabs strategyTypes"
                    role="group"
                    aria-label="Strategy type"
                  >
                    {([null, "Pine Script", "Python"] as const).map((mode) => (
                      <button
                        key={mode ?? "builder"}
                        type="button"
                        disabled={busy}
                        className={scriptMode === mode ? "on" : ""}
                        aria-pressed={scriptMode === mode}
                        onClick={() => {
                          if (mode === scriptMode) return;
                          setScriptMode(mode);
                          showSettings(false);
                          mark("");
                          error("");
                        }}
                      >
                        {mode === "Python"
                          ? "Upload Python"
                          : mode
                            ? "Paste Pine Script"
                            : "Rule builder"}
                      </button>
                    ))}
                  </div>
                )}
                <p>
                  Only rules and defaults are saved here. Filters stay in
                  Backtest.
                </p>
                {rule("Strategy name", "name", undefined, "text")}
                <label>
                  Default candle timeframe
                  <select
                    value={defaultFrame(draft)}
                    onChange={(e) =>
                      edit({ ...draft, timeframe: +e.target.value })
                    }
                  >
                    {intervals.map((n) => (
                      <option key={n} value={n}>
                        {intervalName(n)}
                      </option>
                    ))}
                  </select>
                </label>
                {defaultFrame(draft) === DAY && (
                  <p>
                    Daily mode allows overnight positions. Intraday times stay
                    saved for intraday runs.
                  </p>
                )}
                {scriptMode ? (
                  <div>
                    <div
                      className="switch importTabs"
                      role="group"
                      aria-label={pythonMode ? "Python editor" : "Pine editor"}
                    >
                      <button
                        type="button"
                        disabled={!source.trim() || busy}
                        aria-pressed={settings}
                        className={settings ? "on" : ""}
                        onClick={() => {
                          if (!settings)
                            pythonMode
                              ? checkScript(scriptData, true)
                              : showSettings(true);
                        }}
                      >
                        Settings
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        aria-pressed={!settings}
                        className={!settings ? "on" : ""}
                        onClick={() => showSettings(false)}
                      >
                        {scriptMode}
                      </button>
                    </div>
                    {settings ? (
                      <ScriptSettings
                        source={source}
                        onChange={paste}
                        pythonFields={pythonMode ? pythonFields : undefined}
                      />
                    ) : (
                      <>
                        {pythonMode && (
                          <div className="pythonUpload">
                            <label>
                              <Upload aria-hidden="true" />
                              Upload .py file
                              <input
                                type="file"
                                accept=".py"
                                disabled={busy}
                                onChange={(e) => {
                                  const file = e.currentTarget.files?.[0];
                                  e.currentTarget.value = "";
                                  if (file) void uploadPython(file);
                                }}
                              />
                            </label>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={downloadPython}
                            >
                              <Download aria-hidden="true" />
                              {source.trim()
                                ? "Download .py"
                                : "Download example"}
                            </button>
                          </div>
                        )}
                        <div className="row pineTitle">
                          <label htmlFor={pythonMode ? "python" : "pine"}>
                            {scriptMode}
                          </label>
                          <button
                            type="button"
                            disabled={busy || !!source.trim()}
                            onClick={() =>
                              pythonMode
                                ? paste(pythonExample, "EMA crossover (Python)")
                                : paste(example)
                            }
                          >
                            Load example
                          </button>
                        </div>
                        <textarea
                          id={pythonMode ? "python" : "pine"}
                          spellCheck={false}
                          autoCapitalize="off"
                          autoComplete="off"
                          required
                          value={source}
                          readOnly={busy}
                          placeholder={
                            pythonMode
                              ? 'def strategy(df, period=20):\n    close = df["close"]\n    average = close.rolling(period).mean()\n    return {"long_entry": close > average, "long_exit": close < average}'
                              : '//@version=6\nstrategy("My strategy", overlay=true)\n\n// Paste your strategy here'
                          }
                          onChange={(e) => paste(e.target.value)}
                        />
                      </>
                    )}
                    <div className="row pineActions">
                      <button
                        type="button"
                        disabled={busy || !source.trim()}
                        onClick={() => checkScript(scriptData)}
                      >
                        Check script
                      </button>
                      {checked && checked === source && !err ? (
                        <b className="green">Script supported</b>
                      ) : (
                        <small>{source.length.toLocaleString()} / 24,000</small>
                      )}
                    </div>
                    {draft.id !== "new" && (
                      <label className="confirm">
                        <input
                          type="checkbox"
                          checked={copy}
                          onChange={(e) => setCopy(e.target.checked)}
                        />
                        Save as copy
                      </label>
                    )}
                    {pythonMode ? (
                      <>
                        <p>
                          Use a Python strategy function with OHLCV columns.
                          CheckBack reads supported expressions locally. Orders
                          fill at the next candle’s open.
                        </p>
                        <details>
                          <summary>Python format and limits</summary>
                          <p>
                            Define strategy(df, ...) or generate_signals(df,
                            ...). Use numeric or boolean defaults to make
                            parameters editable in Settings. Columns are open,
                            high, low, close and volume.
                          </p>
                          <p>
                            Return a dictionary of boolean series named
                            long_entry, long_exit, short_entry and short_exit.
                            Include at least one entry. Optional plots can
                            contain up to three series. You can also return df
                            with signal columns, or a numeric target series with
                            1 for long, 0 for flat and −1 for short.
                          </p>
                          <p>
                            Supported operations include arithmetic,
                            comparisons, &amp;, |, ~, shift, diff, pct_change,
                            abs, fillna, rolling mean, sum, min, max and std,
                            ewm(span=...).mean() and np.where. Use only past or
                            current candles.
                          </p>
                          <p>
                            This is a restricted Python format. No custom
                            libraries, loops, file access or broker calls. One
                            position per stock. Opposite entries reverse the
                            position. Intraday positions close at session end.
                          </p>
                        </details>
                      </>
                    ) : (
                      <>
                        {" "}
                        <p>
                          Local Pine subset · Orders fill at the next bar’s
                          open. Intraday positions close at session end.
                          Backtest capital and fees override script settings.
                        </p>
                        <details>
                          <summary>Supported syntax and limits</summary>
                          <p>
                            Use strategy(), OHLCV, previous bars [1], simple
                            inputs, arithmetic, comparisons, and/or/not, if
                            blocks, ta.sma, ema, rsi, stdev, bb, highest,
                            lowest, crossover, crossunder and cross. Market
                            orders use strategy.entry, strategy.close and
                            strategy.close_all. Up to three plot series appear
                            on price.
                          </p>
                          <p>
                            One position at a time. No strategy.exit, stops,
                            limits, pyramiding, custom quantities, loops, else
                            blocks or request.security. Only supported scripts
                            can be saved.
                          </p>
                        </details>
                      </>
                    )}
                  </div>
                ) : (
                  <>
                    <div className="pair">
                      {rule("Entry rule", "mode", [
                        "Bollinger breakout",
                        "Moving average cross",
                        "Channel breakout",
                      ])}
                      {rule("Direction", "direction", [
                        "Both",
                        "Long",
                        "Short",
                      ])}
                      {rule("Entry period", "period")}
                      {draft.mode === "Bollinger breakout" &&
                        rule("Standard deviations", "deviations")}
                      {rule("Min body / range (0–1)", "body")}
                      {rule("Exit SMA period", "exit")}
                      {rule("Stop loss", "stop", [
                        "Signal candle",
                        "Fill candle",
                        "Fixed %",
                        "Off",
                      ])}
                      {draft.stop === "Fixed %" &&
                        rule("Stop distance (%)", "risk")}
                      {rule("After (IST)", "start", undefined, "time")}
                      {rule("Last fill", "last", undefined, "time")}
                      {rule("Square off", "flat", undefined, "time")}
                    </div>
                    <p>
                      Long on a close above the upper level, short below the
                      lower. SMA crosses require a change of side. Exit on a
                      close across the exit SMA against the position. A
                      fill-candle stop becomes active on the following bar.
                    </p>
                  </>
                )}
              </>
            )}
            {warning}
            <button className="primary run" disabled={busy}>
              {busy
                ? "Working…"
                : modal === "Broker"
                  ? db.connected
                    ? "Disconnect"
                    : "Connect Angel One"
                  : scriptMode && copy
                    ? "Save copy"
                    : "Save strategy"}
            </button>
          </form>
        </div>
      )}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
