import { useMemo, useState } from "react";
import { money, type Performance, type ClosedTrade } from "./performance";

type Unit = "amount" | "percent";
const compact = new Intl.NumberFormat("en-IN", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const dates = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});
const height = 300;
const grid = [0, 0.25, 0.5, 0.75, 1];

function scaleText(v: number, unit: Unit) {
  if (!v) return unit === "amount" ? "₹0" : "0%";
  if (unit === "percent")
    return "−" + (v < 0.01 ? v.toPrecision(2) : v.toFixed(2)) + "%";
  return "−₹" + (v < 10 ? v.toFixed(2) : compact.format(v));
}

export default function Drawdown({
  trades,
  performance,
  grouped = false,
}: {
  trades: ClosedTrade[];
  performance: Performance;
  grouped?: boolean;
}) {
  const [unit, setUnit] = useState<Unit>("amount");
  const [inspect, setInspect] = useState<number | null>(null);
  const { curve, worst } = performance;
  const label = grouped ? "Close" : "Trade";
  const n = trades.length;
  const deepest = worst[unit];
  const max = curve[deepest][unit];
  const index = inspect !== null && inspect <= n ? inspect : deepest || n;
  const selected = curve[index][unit];
  const value =
    unit === "amount" ? money(-selected) : scaleText(selected, unit);
  const stamp = index
    ? dates.format(new Date(trades[index - 1].exit + "Z")) + " IST"
    : "Start";
  const path = useMemo(() => {
    if (!n) return "";
    return curve
      .map(
        (v, i) =>
          (i ? "L" : "M") +
          ((1000 * i) / n).toFixed(3) +
          "," +
          (max ? (height * v[unit]) / max : 0).toFixed(2),
      )
      .join(" ");
  }, [curve, n, unit, max]);
  const steps = Math.max(1, Math.min(n, 4));
  const ticks = Array.from({ length: steps + 1 }, (_, i) =>
    Math.round((n * i) / steps),
  );
  const change = (key: Unit) => {
    setUnit(key);
    setInspect(null);
  };
  if (!n)
    return (
      <div className="ddEmpty">
        <p>Drawdown will appear after the first closed trade.</p>
      </div>
    );
  return (
    <div className="ddPanel">
      <div className="row ddHeader">
        <div className="ddInfo">
          <b>
            {deepest === index && max > 0 ? "Deepest drop" : "Drawdown"}{" "}
            <span className={selected ? "red" : ""}>{value}</span>
          </b>
          <span>
            {index ? label + index + " · " : ""}
            {stamp}
          </span>
        </div>
        <div className="switch" role="group" aria-label="Drawdown unit">
          <button
            type="button"
            aria-pressed={unit === "amount"}
            onClick={() => change("amount")}
            className={unit === "amount" ? "on" : ""}
          >
            ₹
          </button>
          <button
            type="button"
            aria-pressed={unit === "percent"}
            onClick={() => change("percent")}
            className={unit === "percent" ? "on" : ""}
          >
            %
          </button>
        </div>
      </div>
      <div className="ddPlot">
        {(max ? grid : [0]).map((t) => (
          <span className="ddY" key={t} style={{ top: t * 100 + "%" }}>
            {scaleText(t * max, unit)}
          </span>
        ))}
        <svg
          preserveAspectRatio="none"
          viewBox={`0 0 1000 ${height}`}
          aria-label={
            grouped
              ? "Drawdown after simultaneous exits are combined"
              : "Drawdown from peak equity after each closed trade"
          }
          role="img"
        >
          <defs>
            <linearGradient id="underwater" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="#e95060" stopOpacity=".08" />
              <stop offset="100%" stopColor="#e95060" stopOpacity=".33" />
            </linearGradient>
          </defs>
          {grid.map((t) => (
            <line
              key={t}
              y1={t * height}
              y2={t * height}
              x2="1000"
              stroke={t ? "#dfe5ed" : "#b5c0ce"}
              strokeDasharray={t ? "5 5" : undefined}
            />
          ))}
          <path d={path + " L1000,0 Z"} fill="url(#underwater)" />
          <path
            d={path}
            fill="none"
            stroke="#d74455"
            strokeWidth="1.8"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        <div className="ddCursor" style={{ left: (index * 100) / n + "%" }}>
          <div style={{ top: max ? (100 * selected) / max + "%" : 0 }} />
        </div>
        <input
          type="range"
          min={0}
          max={n}
          value={index}
          aria-label={
            grouped ? "Inspect drawdown by close" : "Inspect drawdown by trade"
          }
          aria-valuetext={`${label} ${index}, ${stamp}, ${value}`}
          onChange={(e) => setInspect(Number(e.target.value))}
          onPointerMove={(e) => {
            const bounds = e.currentTarget.getBoundingClientRect();
            setInspect(
              Math.max(
                0,
                Math.min(
                  n,
                  Math.round((n * (e.clientX - bounds.left)) / bounds.width),
                ),
              ),
            );
          }}
          onPointerLeave={(e) => {
            if (e.pointerType === "mouse") setInspect(null);
          }}
          onBlur={() => setInspect(null)}
        />
        {ticks.map((i) => (
          <span
            key={i}
            className="ddX"
            style={{
              left: (100 * i) / n + "%",
              transform:
                i === n
                  ? "translateX(-100%)"
                  : i
                    ? "translateX(-50%)"
                    : undefined,
            }}
          >
            {i === 0 ? "Start" : i === n ? label + i : i}
          </span>
        ))}
      </div>
    </div>
  );
}
