export type Progress = { index: number; total: number; symbol: string };

export function requireCoverage(part: Record<string, any>, symbol: string) {
  const data = part.coverage;
  if (
    data?.verified !== true ||
    data.source_rows !== data.expected_rows ||
    (part.candles ?? part.bars?.length) !== data.expected_candles ||
    part.gaps ||
    part.dropped
  )
    throw Error(
      "Unverified candle coverage for " +
        symbol +
        ". Restart CheckBack and run again.",
    );
}

export async function runBucket(
  data: object,
  preview: boolean,
  progress: (step: Progress) => void,
  signal: AbortSignal,
) {
  const response = await fetch("/api/run?progress=true&preview=" + preview, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-CheckBack": "1" },
    body: JSON.stringify(data),
    signal,
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw Error(
      error?.detail || "Bucket request failed. Check the local server.",
    );
  }
  if (
    !response.body ||
    !response.headers.get("Content-Type")?.includes("application/x-ndjson")
  ) {
    throw Error("Restart CheckBack to enable stock buckets.");
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  let result;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    let offset = pending.length;
    pending += value;
    let i;
    while ((i = pending.indexOf("\n", offset)) !== -1) {
      offset = 0;
      const item = JSON.parse(pending.slice(0, i));
      pending = pending.slice(i + 1);
      if (item.detail) throw Error(item.detail);
      if (item.index) progress(item);
      else result = item;
    }
  }
  if (
    !result?.members ||
    result.members.length !== result.config.bucket.symbols.length
  )
    throw Error("Incomplete bucket response. Run the bucket again.");
  if (result.config.source === "Broker")
    for (const part of result.members) requireCoverage(part, part.symbol);
  return result;
}
