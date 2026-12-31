import { useMemo, useState } from "react";
import { money } from "./performance";
import { histogram, type Point, type Simulation } from "./simulation";

const compact = new Intl.NumberFormat("en-IN", {
  maximumFractionDigits: 1,
  notation: "compact",
  style: "currency",
  currency: "INR",
});
export const percent = (p: number) => {
  const value = p * 100;
  if (value > 0 && value < 0.01) return "<0.01%";
  if (value > 99.99 && value < 100) return ">99.99%";
  return +value.toFixed(2) + "%";
};
const number = (n: number) => n.toLocaleString("en-IN");

function scale(points: Point[], lines: number[][]) {
  let min = 0,
    max = 0;
  for (const p of points) {
    min = Math.min(min, p.low, p.actual, p.gross);
    max = Math.max(max, p.high, p.actual, p.gross);
  }
  for (const line of lines)
    for (const v of line) {
      min = Math.min(min, v);
      max = Math.max(max, v);
    }
  const span = max - min || 2;
  const base = 10 ** Math.floor(Math.log10(span / 5));
  const step =
    base * ([1, 2, 2.5, 5, 10].find((x) => x * base >= span / 5) ?? 10);
  const top = max + span * 0.07,
    bottom = min - span * 0.07;
  const ticks = [];
  for (let k = Math.ceil(bottom / step); k <= Math.floor(top / step); k++)
    ticks.push(k * step);
  return { ticks, y: (v: number) => ((top - v) / (top - bottom)) * 100 };
}

type FanProps = {
  points: Point[];
  samples: number[][];
  selected?: number[];
  path?: number;
};

export function Fan({ points, samples, selected, path }: FanProps) {
  const [hover, setHover] = useState<number>();
  const last = points[points.length - 1];
  const index = hover ?? points.length - 1;
  const p = points[index] || last;
  const overlap = points.every((v) => v.gross === v.actual);
  const { ticks, y, curves } = useMemo(() => {
    const { ticks, y } = scale(
      points,
      selected ? [...samples, selected] : samples,
    );
    const coords = (values: number[]) =>
      values.map(
        (v, i) =>
          ((points[i].trade / last.trade) * 1000).toFixed(2) +
          "," +
          (3 * y(v)).toFixed(2),
      );
    const line = (k: keyof Point) => coords(points.map((p) => p[k]));
    const band = (high: keyof Point, low: keyof Point) =>
      [...line(high), ...line(low).reverse()].join(" ");
    const curves = (
      <>
        {ticks.map((v) => (
          <line
            key={v}
            x2="1000"
            y1={3 * y(v)}
            y2={3 * y(v)}
            stroke="#e2e9ef"
          />
        ))}
        <polygon points={band("high", "low")} fill="#d8f4ed" />
        <polygon points={band("upper", "lower")} fill="#a7e5d5" />
        <line
          x2="1000"
          y1={3 * y(0)}
          y2={3 * y(0)}
          stroke="#8595a9"
          strokeDasharray="5 5"
        />
        <g
          fill="none"
          stroke="#486984"
          strokeWidth="1.05"
          strokeOpacity={Math.min(0.38, 1.06 / Math.sqrt(samples.length))}
        >
          {samples.map((values, i) => (
            <path
              key={i}
              d={"M" + coords(values).join(" L")}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </g>
        {!overlap && (
          <polyline
            points={line("gross").join(" ")}
            fill="none"
            stroke="#ba690f"
            vectorEffect="non-scaling-stroke"
            strokeDasharray="6 4"
            strokeWidth="1.9"
          />
        )}
        <polyline
          points={line("median").join(" ")}
          fill="none"
          stroke="#00806a"
          vectorEffect="non-scaling-stroke"
          strokeWidth="2.2"
        />
        <polyline
          points={line("actual").join(" ")}
          fill="none"
          stroke="#6947ce"
          vectorEffect="non-scaling-stroke"
          strokeWidth="2.4"
        />
        {selected && (
          <path
            d={"M" + coords(selected).join(" L")}
            fill="none"
            stroke="#1468df"
            strokeWidth="2.2"
            vectorEffect="non-scaling-stroke"
          />
        )}
      </>
    );
    return { ticks, y, curves };
  }, [points, samples, selected, last]);
  const x = (trade: number) => (100 * trade) / last.trade + "%";
  const steps = Math.min(4, last.trade);
  return (
    <>
      <div className="fanLegend">
        <span>5th–95th</span>
        <span className="innerBand">25th–75th</span>
        {samples.length > 0 && <span className="simLine">Sample paths</span>}
        <span className="medianLine">Median</span>
        <span className="netLine">Backtest · After charges</span>
        {!overlap && <span className="grossLine">Before charges</span>}
        {selected && <span className="selectedLine">Path {path}</span>}
      </div>
      <div className="fan">
        {ticks.map((v) => (
          <span key={v} style={{ top: y(v) + "%" }}>
            {compact.format(v)}
          </span>
        ))}
        <svg
          preserveAspectRatio="none"
          viewBox="0 0 1000 300"
          role="img"
          aria-label="Net simulated trade paths, median and percentile bands compared with backtest P&L before and after charges"
        >
          {curves}
        </svg>
        <div className="fanCursor" style={{ left: x(p.trade) }}>
          <i style={{ top: y(p.median) + "%", background: "#00806a" }} />
          <i style={{ top: y(p.actual) + "%", background: "#6947ce" }} />
          {!overlap && (
            <i style={{ top: y(p.gross) + "%", background: "#ba690f" }} />
          )}
          {selected && (
            <i
              style={{ top: y(selected[index]) + "%", background: "#1468df" }}
            />
          )}
        </div>
        <input
          type="range"
          min={0}
          max={points.length - 1}
          value={index}
          aria-label="Inspect simulation by trade"
          aria-valuetext={`Trade ${p.trade}, median ${money(p.median)}, backtest ${money(p.actual)}`}
          onChange={(e) => setHover(+e.target.value)}
          onPointerMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            setHover(
              Math.min(
                points.length - 1,
                Math.max(
                  0,
                  Math.round(
                    ((e.clientX - rect.left) / rect.width) *
                      (points.length - 1),
                  ),
                ),
              ),
            );
          }}
          onPointerLeave={(e) => {
            if (e.pointerType === "mouse") setHover(undefined);
          }}
          onBlur={() => setHover(undefined)}
        />
        {Array.from({ length: steps + 1 }, (_, i) => {
          const trade = Math.round((i * last.trade) / steps);
          return (
            <small
              key={trade}
              style={{
                left: x(trade),
                transform:
                  i === steps
                    ? "translateX(-100%)"
                    : i
                      ? "translateX(-50%)"
                      : undefined,
              }}
            >
              {i === 0
                ? "Start"
                : i === steps
                  ? "Trade " + number(trade)
                  : number(trade)}
            </small>
          );
        })}
      </div>
      <div className="fanRead">
        <div className="row">
          <b>Trade {p.trade}</b>
          {selected && (
            <strong>
              Path {path} · {money(selected[index])}
            </strong>
          )}
          <span>{percent(p.loss)} of paths below zero</span>
        </div>
        <div className="mcQuantiles">
          {(
            [
              ["5th", p.low],
              ["25th", p.lower],
              ["Median", p.median],
              ["75th", p.upper],
              ["95th", p.high],
            ] as const
          ).map(([label, value]) => (
            <span key={label}>
              {label}
              <strong>{money(value)}</strong>
            </span>
          ))}
        </div>
        <div className="mcCompare">
          <span>
            Before charges <strong>{money(p.gross)}</strong>
          </span>
          <span>
            Charges{" "}
            <strong>
              {money(
                (Math.round(p.gross * 100) - Math.round(p.actual * 100)) / 100,
              )}
            </strong>
          </span>
          <span>
            After charges <strong>{money(p.actual)}</strong>
          </span>
        </div>
      </div>
      {overlap && (
        <p>
          The purple line shows both before and after charges because the values
          coincide.
        </p>
      )}
    </>
  );
}

export function Distribution({
  result,
  drop,
}: {
  result: Simulation;
  drop: boolean;
}) {
  const values = drop ? result.drops : result.finals;
  const { bins, peak, quantiles } = useMemo(() => {
    const bins = histogram(values);
    const sorted = values.slice().sort();
    const quantiles = [1, 5, 25, 50, 75, 95, 99].map((q) => ({
      q,
      value: sorted[Math.ceil((values.length * q) / 100) - 1],
    }));
    return { bins, peak: Math.max(...bins.map((b) => b.count)), quantiles };
  }, [values]);
  const [inspect, setInspect] = useState<number>();
  const bin = bins[inspect ?? bins.findIndex((b) => b.count === peak)];
  const range = (b: typeof bin) =>
    b.from === b.to ? money(b.from) : money(b.from) + " to " + money(b.to);
  const label = drop ? "Maximum drawdown" : "Final net P&L";
  return (
    <div className="mcDist">
      <div className="row">
        <b>
          {label} · {range(bin)}
        </b>
        <span>
          {number(bin.count)} paths ({percent(bin.count / result.paths)})
        </span>
      </div>
      <div
        className="mcBins"
        role="group"
        aria-label={label + " distribution"}
        onPointerLeave={() => setInspect(undefined)}
      >
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <div key={f} style={{ bottom: f * 100 + "%" }}>
            <span>{percent((f * peak) / result.paths)}</span>
          </div>
        ))}
        {bins.map((b, i) => (
          <button
            type="button"
            key={i}
            aria-label={range(b) + ", " + b.count + " paths"}
            onFocus={() => setInspect(i)}
            onBlur={() => setInspect(undefined)}
            onClick={() => setInspect(i)}
            onPointerEnter={() => setInspect(i)}
            className={b === bin ? "on" : ""}
          >
            <span
              style={{
                height: (b.count / peak) * 100 + "%",
                background: drop ? "#8462cf" : b.to < 0 ? "#e25265" : "#119a82",
              }}
            />
          </button>
        ))}
      </div>
      <div className="row mcBinEnds">
        <span>{money(bins[0].from)}</span>
        {bins.length > 1 && <span>{money(bins.at(-1)!.to)}</span>}
      </div>
      <div className="fanRead">
        <div className="mcQuantiles">
          {quantiles.map(({ q, value }) => (
            <span key={q}>
              {q === 50 ? "Median" : "P" + q}
              <strong>{money(value)}</strong>
            </span>
          ))}
        </div>
      </div>
      <p>
        {drop
          ? "Each path contributes its largest peak-to-trough loss, shown as a positive amount."
          : "Each path contributes its final P&L after charges. Red bars group losses and green bars group non-negative results."}{" "}
        {bins.length === 1
          ? "Every path has the same result."
          : "Select a bar for the exact range and share of paths."}
      </p>
    </div>
  );
}
