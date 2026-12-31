import { useState, useEffect, useMemo } from "react";
import {
  ChartSpline,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Route,
} from "lucide-react";
import { money } from "./performance";
import { Fan, Distribution, percent } from "./MonteCharts";
import {
  DEFAULT_SEED,
  MAX_PATHS,
  METHODS,
  blockSize,
  replay,
  type Method,
  type Simulation,
} from "./simulation";

type Props = {
  trades: {
    pnl: number;
    gross?: number;
    price?: number;
    fill?: number;
    qty?: number;
    symbol?: string;
    side?: string;
    entry?: string;
  }[];
  scope?: string;
  side: string;
  timeRange?: string;
};

const count = (v: number) => v.toLocaleString("en-IN");
const views = ["P&L paths", "Final P&L", "Max drawdown"] as const;
type View = (typeof views)[number];

function Sequence({
  trades,
  sequence,
}: {
  trades: Props["trades"];
  sequence: ReturnType<typeof replay>;
}) {
  const [page, setPage] = useState(0);
  const size = 6,
    start = page * size,
    end = Math.min(trades.length, start + size);
  return (
    <>
      <div className="scroll">
        <table aria-label="Trades in selected simulation path">
          <thead>
            <tr>
              <th>Step</th>
              <th>Original trade</th>
              {trades[0]?.symbol && <th>Stock</th>}
              <th>Entry (IST)</th>
              <th>Side</th>
              <th>Net P&amp;L</th>
              <th>Running P&amp;L</th>
              <th>Drawdown</th>
            </tr>
          </thead>
          <tbody>
            {Array.from(sequence.order.slice(start, end), (source, i) => {
              const step = start + i + 1,
                trade = trades[source];
              return (
                <tr key={step}>
                  <td>{step}</td>
                  <td>#{source + 1}</td>
                  {trade.symbol && <td>{trade.symbol}</td>}
                  <td>{trade.entry?.replace("T", " ") ?? "—"}</td>
                  <td>{trade.side ?? "—"}</td>
                  <td
                    className={
                      trade.pnl > 0 ? "green" : trade.pnl < 0 ? "red" : ""
                    }
                  >
                    {money(trade.pnl)}
                  </td>
                  <td>{money(sequence.net[step])}</td>
                  <td>{money(sequence.drawdown[step])}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="row mcPager">
        <span>
          Steps {start + 1}–{end} of {count(trades.length)} · Original trades
          numbered by execution order
        </span>
        <div className="mcControls">
          <button
            type="button"
            aria-label="Previous steps"
            disabled={!page}
            onClick={() => setPage(page - 1)}
          >
            <ChevronLeft />
          </button>
          <button
            type="button"
            aria-label="Next steps"
            disabled={end >= trades.length}
            onClick={() => setPage(page + 1)}
          >
            <ChevronRight />
          </button>
        </div>
      </div>
    </>
  );
}

function useChartSettings() {
  const [view, setView] = useState<View>("P&L paths");
  const [visible, setVisible] = useState(25);
  const [inspect, setInspect] = useState(false);
  const [index, setIndex] = useState(0);
  return {
    view,
    setView,
    visible,
    setVisible,
    inspect,
    setInspect,
    index,
    setIndex,
  };
}

function Results({
  result,
  trades,
  settings,
}: {
  result: Simulation;
  trades: Props["trades"];
  settings: ReturnType<typeof useChartSettings>;
}) {
  const {
    view,
    setView,
    visible,
    setVisible,
    inspect,
    setInspect,
    index,
    setIndex,
  } = settings;
  const [input, setInput] = useState(String(index + 1));
  const choose = (j: number) => {
    setIndex(j);
    setInput(String(j + 1));
  };
  const { paths, points, ranked, drops, finals } = result;
  const end = points.at(-1)!;
  const samples = useMemo(
    () => result.samples.slice(0, visible),
    [result, visible],
  );
  const sequence = useMemo(
    () =>
      inspect && view === "P&L paths"
        ? replay(
            trades.map((t) => t.pnl),
            result,
            index,
          )
        : undefined,
    [inspect, index, result, trades, view],
  );
  const jumps = useMemo(
    () =>
      [
        ["Lowest final P&L", ranked[0]],
        ["5th percentile", ranked[Math.ceil(paths * 0.05) - 1]],
        ["Median final P&L", ranked[Math.ceil(paths * 0.5) - 1]],
        ["95th percentile", ranked[Math.ceil(paths * 0.95) - 1]],
        ["Highest final P&L", ranked[paths - 1]],
        [
          "Smallest drawdown",
          drops.reduce((best, v, i) => (v < drops[best] ? i : best), 0),
        ],
        [
          "Largest drawdown",
          drops.reduce((worst, v, i) => (v > drops[worst] ? i : worst), 0),
        ],
      ] as const,
    [ranked, paths, drops],
  );
  return (
    <>
      <div className="mcStats">
        <div>
          Paths ending in loss<b>{percent(result.loss)}</b>
        </div>
        <div>
          Median final P&amp;L<b>{money(end.median)}</b>
        </div>
        <div>
          5th percentile P&amp;L<b>{money(end.low)}</b>
        </div>
        <div>
          95th percentile max drawdown<b>{money(result.drawdown)}</b>
        </div>
      </div>
      <div className="row mcChartBar">
        <div className="switch" role="group" aria-label="Simulation chart">
          {views.map((name) => (
            <button
              type="button"
              key={name}
              aria-pressed={view === name}
              className={view === name ? "on" : ""}
              onClick={() => setView(name)}
            >
              {name}
            </button>
          ))}
        </div>
        {view === "P&L paths" && (
          <div className="mcControls">
            <select
              aria-label="Visible sample paths"
              value={visible}
              onChange={(e) => setVisible(+e.target.value)}
            >
              {[0, 10, 25, 50, 100].map((n) => (
                <option value={n} key={n}>
                  {n ? "Show " + n + " paths" : "Bands only"}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-pressed={inspect}
              onClick={() => setInspect(!inspect)}
            >
              <Route />
              Inspect path
            </button>
          </div>
        )}
      </div>
      {view === "P&L paths" ? (
        <>
          {sequence && (
            <div className="row mcPicker">
              <div className="mcControls">
                <button
                  type="button"
                  disabled={index === 0}
                  aria-label="Previous path"
                  onClick={() => choose(index - 1)}
                >
                  <ChevronLeft />
                </button>
                <label>
                  Path
                  <input
                    type="number"
                    min="1"
                    max={paths}
                    value={input}
                    aria-label="Path number"
                    onChange={(e) => {
                      setInput(e.target.value);
                      const n = e.target.valueAsNumber;
                      if (Number.isInteger(n) && n >= 1 && n <= paths)
                        setIndex(n - 1);
                    }}
                    onBlur={() => choose(index)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") choose(index);
                    }}
                  />
                  of {count(paths)}
                </label>
                <button
                  type="button"
                  disabled={index === paths - 1}
                  aria-label="Next path"
                  onClick={() => choose(index + 1)}
                >
                  <ChevronRight />
                </button>
              </div>
              <select
                aria-label="Jump to a path"
                value=""
                onChange={(e) => choose(jumps[+e.target.value][1])}
              >
                <option disabled value="">
                  Jump to a path…
                </option>
                {jumps.map(([name], i) => (
                  <option
                    key={name}
                    value={i}
                    disabled={result.method === "shuffle" && i < 5}
                  >
                    {name}
                  </option>
                ))}
              </select>
              <span>
                Final <b>{money(finals[index])}</b> · Max drop{" "}
                <b>{money(drops[index])}</b>
              </span>
            </div>
          )}
          <Fan
            points={points}
            samples={samples}
            selected={sequence?.line}
            path={index + 1}
          />
          {sequence && (
            <Sequence key={index} trades={trades} sequence={sequence} />
          )}
        </>
      ) : (
        <Distribution
          key={view}
          result={result}
          drop={view === "Max drawdown"}
        />
      )}
      {trades.length < 30 && (
        <p className="notice">
          Only {trades.length} closed trades are available. More paths reuse
          these trades, so the simulation may miss some possible outcomes.
        </p>
      )}
      <details>
        <summary>How to read this simulation</summary>
        <p>
          Each of the {count(paths)} paths uses {count(trades.length)} closed
          trades from these backtest filters. Different paths can repeat the
          same sequence, especially with a small sample. Costs travel with each
          trade. The simulation uses fixed rupee amounts without compounding or
          capital limits.
        </p>
        <p>
          The two shaded bands cover the middle 90% and 50% of net outcomes at
          each checkpoint. They use all {count(paths)} paths. The thin lines
          show individual sequences. Inspect any path to see its actual trade
          order. The purple line tracks backtest P&amp;L after charges and the
          dashed amber line tracks it before charges.
        </p>
        <p>
          Hover, tap or use arrow keys to inspect {count(points.length - 1)}{" "}
          checkpoints. The simulation measures drawdown after every trade,
          including those between checkpoints. About 95% of paths had a maximum
          peak-to-trough loss of {money(result.drawdown)} or less.
        </p>
        <p>
          Choose New combinations to change the random seed. Reset restores the
          first set for the selected method. These scenarios reuse backtest
          results and cannot predict unseen trades or future market conditions.
        </p>
      </details>
    </>
  );
}

export default function MonteCarlo({ trades, side, timeRange, scope }: Props) {
  const [paths, setPaths] = useState(5000);
  const settings = useChartSettings();
  const [mode, setMode] = useState<Method>("resample");
  const [batch, setBatch] = useState(1);
  const seed = DEFAULT_SEED + batch - 1;
  const enabled = trades.length >= 2;
  const method = trades.length > blockSize(mode) ? mode : "resample";
  const [output, setOutput] = useState<{
    trades: Props["trades"];
    paths: number;
    method: Method;
    seed: number;
    data: Simulation | null;
  }>();
  useEffect(() => {
    if (!enabled) return;
    const worker = new Worker(new URL("./monte.worker.ts", import.meta.url), {
      type: "module",
    });
    const finish = (data: Simulation | null) =>
      setOutput({ trades, paths, method, seed, data });
    worker.onmessage = (e) => finish(e.data);
    worker.onerror = () => finish(null);
    const gross = trades.map((t) => {
      if (t.gross != null) return t.gross;
      if (t.price != null && t.fill != null && t.qty != null)
        return (t.fill - t.price) * t.qty * (t.side === "Short" ? -1 : 1);
      return t.pnl;
    });
    worker.postMessage({
      paths,
      seed,
      method,
      pnl: trades.map((t) => t.pnl),
      gross,
    });
    return () => worker.terminate();
  }, [trades, paths, method, seed, enabled]);
  const result =
    output?.trades === trades &&
    output.paths === paths &&
    output.method === method &&
    output.seed === seed
      ? output.data
      : undefined;
  return (
    <div className="panel mc">
      <div className="row">
        <h2>
          <ChartSpline />
          Monte Carlo simulation
        </h2>
        <div className="mcControls">
          <select
            aria-label="Trade sampling method"
            disabled={!enabled}
            value={method}
            onChange={(e) => setMode(e.target.value as Method)}
          >
            {(Object.keys(METHODS) as Method[]).map((m) => (
              <option
                value={m}
                disabled={trades.length <= blockSize(m)}
                key={m}
              >
                {METHODS[m]}
              </option>
            ))}
          </select>
          <select
            aria-label="Simulation paths"
            disabled={!enabled}
            value={paths}
            onChange={(e) => {
              const n = +e.target.value;
              if (settings.index >= n) settings.setIndex(0);
              setPaths(n);
            }}
          >
            {[1000, 5000, 10000, MAX_PATHS].map((n) => (
              <option value={n} key={n}>
                {count(n)} paths
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={!enabled}
            onClick={() => setBatch((b) => b + 1)}
          >
            <RefreshCw />
            New combinations
          </button>
        </div>
      </div>
      <p>
        {scope && scope + " · "}
        {side === "Both" ? "Both directions" : side + " only"}
        {timeRange && " · " + timeRange} · {trades.length} trades per path · Net
        P&amp;L in INR · Set {batch}
        {batch > 1 && (
          <button type="button" className="mcReset" onClick={() => setBatch(1)}>
            Reset to set 1
          </button>
        )}
      </p>
      {!enabled ? (
        <p className="notice">
          Select at least two closed trades to simulate outcomes.
        </p>
      ) : (
        <>
          <p className="methodInfo">
            {method === "resample"
              ? "Each trade is drawn independently. Trades can repeat or be skipped."
              : method === "shuffle"
                ? "Every trade appears once in a new order. Final P&L stays fixed while drawdowns can change."
                : "Random groups of " +
                  blockSize(method) +
                  " consecutive trades preserve short streaks. Groups can repeat. The last group is trimmed to fit."}
          </p>
          {result === null ? (
            <p className="warning">
              Simulation unavailable. Try a smaller path count.
            </p>
          ) : !result ? (
            <p role="status">Simulating {count(paths)} paths…</p>
          ) : (
            <Results result={result} trades={trades} settings={settings} />
          )}
        </>
      )}
    </div>
  );
}
