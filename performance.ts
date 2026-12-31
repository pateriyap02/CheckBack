export type ClosedTrade = { pnl: number; exit: string };

export function closedPerformance(trades: ClosedTrade[], capital: number) {
  // The engine sends closed trades in execution order. Keep duplicate exit
  // timestamps and use paise so recovery to an earlier peak is exact.
  let wins = 0,
    losses = 0,
    gains = 0,
    lossAmount = 0;
  let equity = Math.round(capital * 100);
  let peak = equity;
  const curve = [{ amount: 0, percent: 0 }];
  const worst = { amount: 0, percent: 0 };
  for (const trade of trades) {
    const value = Math.round(trade.pnl * 100);
    if (value > 0) {
      wins++;
      gains += value;
    } else if (value < 0) {
      losses++;
      lossAmount -= value;
    }
    equity += value;
    peak = Math.max(peak, equity);
    const drop = peak - equity;
    const point = { amount: drop / 100, percent: (100 * drop) / peak };
    const index = curve.push(point) - 1;
    if (point.amount > curve[worst.amount].amount) worst.amount = index;
    if (point.percent > curve[worst.percent].percent) worst.percent = index;
  }
  const averageWin = wins ? gains / wins / 100 : null;
  const averageLoss = losses ? lossAmount / losses / 100 : null;
  return {
    wins,
    losses,
    averageWin,
    averageLoss,
    gains: gains / 100,
    lossesTotal: lossAmount / 100,
    reward:
      averageLoss !== null && averageWin !== null
        ? averageWin / averageLoss
        : null,
    profitFactor: lossAmount ? gains / lossAmount : gains ? Infinity : null,
    curve,
    worst,
  };
}
export type Performance = ReturnType<typeof closedPerformance>;

export const money = (v: number) =>
  (v < 0 ? "−" : "") +
  "₹" +
  Math.abs(v).toLocaleString("en-IN", {
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
  });

// Portfolio equity moves once per close, even when several stocks exit together.
// Keep the individual trades for win rate, ratios, simulation and the trade log.
export function byClose(trades: ClosedTrade[]): ClosedTrade[] {
  const closes: ClosedTrade[] = [];
  let value = 0;
  for (const trade of trades) {
    if (closes.at(-1)?.exit !== trade.exit) {
      closes.push({ exit: trade.exit, pnl: 0 });
      value = 0;
    }
    value += Math.round(trade.pnl * 100);
    closes[closes.length - 1].pnl = value / 100;
  }
  return closes;
}
