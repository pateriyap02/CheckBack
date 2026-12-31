// Stored timestamps label candle closes in IST. TradingView uses opens.
export function chartTarget(
  symbol: string,
  interval: number,
  close: string,
  opening = 555,
) {
  // A partial final bar can end at any scheduled session boundary.
  const elapsed =
    Number(close.slice(11, 13)) * 60 + Number(close.slice(14, 16)) - opening;
  const duration = elapsed % interval || interval;
  // Use a neutral UTC calendar to subtract minutes from a local wall-clock label.
  const open = new Date(Date.parse(close + "Z") - duration * 60000)
    .toISOString()
    .slice(0, 16);
  const ticker = symbol.replaceAll("-", "_");
  const query = new URLSearchParams({
    symbol: "NSE:" + ticker,
    interval: interval === 1440 ? "1D" : String(interval),
  });
  return { open, url: "https://www.tradingview.com/chart/?" + query };
}
