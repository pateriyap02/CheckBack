import type {
  IChartApi,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
} from "lightweight-charts";

type Bars = readonly (readonly unknown[])[];
export type Profile = {
  first: number;
  last: number;
  base: number;
  step: number;
  bins: Float64Array;
  peak: number;
  lower: number;
  upper: number;
  volume: number;
  valueVolume: number;
};

// Candle data gives total volume but no trade-by-price tape. Spread a bar's
// volume across its high-low range by price overlap, conserving total volume.
export function volumeProfile(
  bars: Bars,
  from: number,
  to: number,
  rows = 36,
): Profile | null {
  const first = Math.max(0, Math.ceil(from)),
    last = Math.min(bars.length - 1, Math.floor(to));
  if (first > last || !Number.isInteger(rows) || rows < 1) return null;
  let min = Infinity,
    max = -Infinity,
    volume = 0;
  for (let i = first; i <= last; i++) {
    const low = Number(bars[i][3]),
      high = Number(bars[i][2]),
      v = Number(bars[i][8]);
    if (
      !Number.isFinite(v) ||
      v < 0 ||
      !Number.isFinite(low) ||
      !Number.isFinite(high) ||
      high < low
    )
      return null;
    min = Math.min(min, low);
    max = Math.max(max, high);
    volume += v;
  }
  if (!(volume > 0)) return null;
  if (min === max) {
    rows = 1;
    min -= 0.005;
    max += 0.005;
  }
  const step = (max - min) / rows;
  const bins = new Float64Array(rows);
  // Accumulate full interior bins with a difference array to keep work linear.
  const deltas = new Float64Array(rows + 1);
  const idx = (p: number) =>
    Math.min(rows - 1, Math.max(0, Math.floor((p - min) / step)));
  for (let i = first; i <= last; i++) {
    const low = Number(bars[i][3]),
      high = Number(bars[i][2]),
      v = Number(bars[i][8]);
    const start = idx(low),
      end = idx(high);
    if (start === end) {
      bins[start] += v;
      continue;
    }
    const density = v / (high - low);
    bins[start] += Math.max(0, min + (start + 1) * step - low) * density;
    bins[end] += Math.max(0, high - (min + end * step)) * density;
    deltas[start + 1] += step * density;
    deltas[end] -= step * density;
  }
  let peak = 0,
    carry = 0;
  for (let i = 0; i < rows; i++) {
    carry += deltas[i];
    bins[i] = Math.max(0, bins[i] + carry);
    if (bins[i] > bins[peak]) peak = i;
  }
  let lower = peak,
    upper = peak,
    valueVolume = bins[peak];
  while (valueVolume < 0.7 * volume && (lower > 0 || upper + 1 < rows)) {
    const below = lower > 0 ? bins[lower - 1] : -1;
    const above = upper + 1 < rows ? bins[upper + 1] : -1;
    valueVolume += below > above ? bins[--lower] : bins[++upper];
  }
  return {
    first,
    last,
    base: min,
    step,
    bins,
    peak,
    lower,
    upper,
    volume,
    valueVolume,
  };
}

export function attachVolumeProfile(
  chart: IChartApi,
  series: ISeriesApi<"Candlestick">,
  bars: Bars,
  publish: (v: Profile | null) => void,
) {
  let profile: Profile | null = null;
  let rows = 0,
    frame = 0;
  let invalidate: (() => void) | undefined;
  const view: IPrimitivePaneView = {
    zOrder: () => "bottom",
    renderer: () => ({
      draw(target) {
        const p = profile;
        if (!p) return;
        target.useMediaCoordinateSpace(
          ({ context: ctx, mediaSize: { width, height } }) => {
            const maxWidth = Math.min(190, width * 0.25);
            const center = series.priceToCoordinate(
              p.base + (p.peak + 0.5) * p.step,
            );
            if (center === null) return;
            ctx.save();
            for (let i = 0; i < p.bins.length; i++) {
              const top = series.priceToCoordinate(p.base + (i + 1) * p.step);
              const bottom = series.priceToCoordinate(p.base + i * p.step);
              if (
                top === null ||
                bottom === null ||
                bottom < 0 ||
                top > height ||
                !p.bins[i]
              )
                continue;
              const w = maxWidth * (p.bins[i] / p.bins[p.peak]);
              ctx.fillStyle =
                i === p.peak
                  ? "#d78316aa"
                  : i >= p.lower && i <= p.upper
                    ? "#2563b464"
                    : "#7697be38";
              ctx.fillRect(width - w, top, w, Math.max(1, bottom - top - 1));
            }
            ctx.beginPath();
            ctx.strokeStyle = "#c37516";
            ctx.setLineDash([4, 4]);
            ctx.moveTo(0, center);
            ctx.lineTo(width, center);
            ctx.stroke();
            ctx.restore();
          },
        );
      },
    }),
  };
  const views = [view];
  const primitive: ISeriesPrimitive = {
    attached: (params) => {
      invalidate = params.requestUpdate;
    },
    paneViews: () => views,
  };
  series.attachPrimitive(primitive);
  const update = () => {
    frame = 0;
    const range = chart.timeScale().getVisibleLogicalRange();
    profile =
      rows && range ? volumeProfile(bars, range.from, range.to, rows) : null;
    publish(profile);
    invalidate?.();
  };
  const schedule = () => {
    if (rows && !frame) frame = requestAnimationFrame(update);
  };
  chart.timeScale().subscribeVisibleLogicalRangeChange(schedule);
  return {
    configure(next: number) {
      rows = next;
      cancelAnimationFrame(frame);
      update();
    },
    remove() {
      cancelAnimationFrame(frame);
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(schedule);
      series.detachPrimitive(primitive);
    },
  };
}
