import { useState } from "react";
import { Layers } from "lucide-react";
import { money } from "./performance";

type Result = Record<string, any>;
type Member = {
  symbol: string;
  count: number;
  wins: number;
  candles: number;
  gross: number;
  charges: number;
  net: number;
  dd: number;
};

export function BucketResults({
  run,
  scope,
  onScope,
}: {
  run: Result;
  scope: string;
  onScope: (symbol: string) => void;
}) {
  const { config, capital_per_stock: perStock, total_capital: total } = run;
  const members: Member[] = run.members;
  const active = members.filter((m) => m.count).length;
  const current = members.find((m) => m.symbol === scope);
  const capital = current ? perStock : total;
  const net = current ? current.net : run.net;
  return (
    <>
      <div className="row bucketHeading">
        <div>
          <b>
            <Layers />
            {config.bucket.name}
          </b>
          <p>
            {config.rules.name} · {config.begin} to {config.end}
          </p>
        </div>
        <label>
          View results
          <select
            value={scope}
            aria-label="View results"
            onChange={(e) => onScope(e.target.value)}
          >
            <option value="">Whole bucket ({members.length})</option>
            {members.map((m) => (
              <option value={m.symbol} key={m.symbol}>
                {m.symbol}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="bucketMetrics">
        <span>
          Starting capital <b>{money(capital)}</b>
        </span>
        <span>
          Ending equity{" "}
          <b>{money((Math.round(net * 100) + capital * 100) / 100)}</b>
        </span>
        <span>
          Net return{" "}
          <b className={net > 0 ? "green" : net < 0 ? "red" : ""}>
            {((net * 100) / capital).toFixed(2)}%
          </b>
        </span>
      </div>
      {!scope && (
        <p className="bucketNote">
          {config.source === "Broker" ? "Angel One" : "Simulated"} · {active} of{" "}
          {members.length} stocks traded · {money(perStock)} per stock ·{" "}
          {run.candles.toLocaleString("en-IN")} candles · {run.days} sessions
        </p>
      )}
      {scope && (
        <button
          className="backToBucket"
          type="button"
          onClick={() => onScope("")}
        >
          Show whole bucket
        </button>
      )}
    </>
  );
}

export function StockBreakdown({
  members,
  onScope,
}: {
  members: Member[];
  onScope: (symbol: string) => void;
}) {
  const [sort, setSort] = useState("selected");
  const rows =
    sort === "selected"
      ? members
      : [...members].sort((a, b) =>
          sort === "profit" ? b.net - a.net : a.net - b.net,
        );
  return (
    <details className="breakdown" open={members.length <= 8}>
      <summary>Performance by stock</summary>
      <div className="row">
        <p>Select a symbol to see its results.</p>
        <select
          aria-label="Sort stocks"
          value={sort}
          onChange={(e) => setSort(e.target.value)}
        >
          <option value="selected">Bucket order</option>
          <option value="profit">Highest profit</option>
          <option value="loss">Highest loss</option>
        </select>
      </div>
      <div className="scroll">
        <table aria-label="Performance by stock">
          <thead>
            <tr>
              {[
                "Stock",
                "Trades",
                "Win rate",
                "Gross P&L",
                "Charges",
                "Max drawdown",
                "Net P&L",
              ].map((k) => (
                <th key={k}>{k}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.symbol} onClick={() => onScope(m.symbol)}>
                <td>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onScope(m.symbol);
                    }}
                  >
                    {m.symbol}
                  </button>
                </td>
                <td>{m.count}</td>
                <td>
                  {m.count ? ((100 * m.wins) / m.count).toFixed(1) + "%" : "—"}
                </td>
                <td>{money(m.gross)}</td>
                <td>{money(m.charges)}</td>
                <td>{money(m.dd)}</td>
                <td className={m.net > 0 ? "green" : m.net < 0 ? "red" : ""}>
                  <b>{money(m.net)}</b>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
