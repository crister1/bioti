import type { Candle, Timeframe, TimeframeMatrix } from "./types";

// Model 1 — Balanced Harmonic Framework + Matrix D (Institutional Macro).
export const MATRIX_A: TimeframeMatrix = { name: "A", label: "Micro Scalp", ltf: "M5", mtf: "M15", htf: "M30" };
export const MATRIX_B: TimeframeMatrix = { name: "B", label: "Day Trade", ltf: "M5", mtf: "M15", htf: "1H" };
export const MATRIX_C: TimeframeMatrix = { name: "C", label: "Swing Momentum", ltf: "M15", mtf: "1H", htf: "4H" };
export const MATRIX_D: TimeframeMatrix = { name: "D", label: "Institutional Macro", ltf: "M15", mtf: "4H", htf: "1D" };

export const ALL_MATRICES = [MATRIX_A, MATRIX_B, MATRIX_C, MATRIX_D];

export function matrixFromLTF(ltf: Timeframe, matrixName?: TimeframeMatrix["name"]): TimeframeMatrix {
  if (matrixName) {
    return ALL_MATRICES.find((matrix) => matrix.name === matrixName && matrix.ltf === ltf)
      ?? (ltf === "M5" ? MATRIX_B : MATRIX_C);
  }
  // M5 is shared by A and B; retain B as the legacy default when no identity is supplied.
  if (ltf === "M5") return MATRIX_B;
  if (ltf === "M15") return MATRIX_C;
  return MATRIX_C;
}

/**
 * IDM tracking timeframes per POI track.
 * Decisional → LTF only. Extreme → MTF first, LTF as the secondary scan.
 */
export function idmTrackingTimeframes(m: TimeframeMatrix, track: "DECISIONAL" | "EXTREME"): Timeframe[] {
  return track === "DECISIONAL" ? [m.ltf] : [m.mtf, m.ltf];
}

export function formatMatrix(m: TimeframeMatrix): string {
  return `${m.ltf} · MTF ${m.mtf} · HTF ${m.htf}`;
}

export function sessionFilterM1(ts: number, newsEvents: number[] = []): boolean {
  const d = new Date(ts);
  const hourUTC = d.getUTCHours();
  if (hourUTC >= 0 && hourUTC < 7) return false;
  for (const evt of newsEvents) {
    if (Math.abs(ts - evt) <= 10 * 60_000) return false;
  }
  return true;
}

export function calculateSpreadBuffer(spread: number): number {
  return spread * 1.5;
}

/** Minutes per timeframe — used to aggregate an LTF candle stream up to MTF/HTF. */
export const TF_MINUTES: Record<Timeframe, number> = {
  M1: 1, M5: 5, M15: 15, M30: 30, "1H": 60, "4H": 240, "1D": 1440,
};

/** Candle timestamps are bar-open times; this returns the exclusive bar-close boundary. */
export function timeframeDurationMs(timeframe: Timeframe): number {
  return TF_MINUTES[timeframe] * 60_000;
}

/** How many LTF candles compose one `to` candle. */
export function tfRatio(from: Timeframe, to: Timeframe): number {
  return Math.max(1, Math.round(TF_MINUTES[to] / TF_MINUTES[from]));
}

/** Aggregate an LTF candle array into higher-timeframe candles (chunked from the most recent bar). */
export function aggregateCandles(candles: Candle[], factor: number): Candle[] {
  if (factor <= 1 || candles.length === 0) return candles;
  const out: Candle[] = [];
  // Align chunks to the END of the array so the newest HTF candle closes with live price.
  const start = candles.length % factor;
  for (let i = start; i + factor <= candles.length; i += factor) {
    const chunk = candles.slice(i, i + factor);
    out.push({
      ts: chunk[0].ts,
      open: chunk[0].open,
      high: Math.max(...chunk.map((c) => c.high)),
      low: Math.min(...chunk.map((c) => c.low)),
      close: chunk[chunk.length - 1].close,
      volume: chunk.reduce((a, c) => a + c.volume, 0),
    });
  }
  return out;
}

/** Convenience: build the MTF + HTF views of an LTF stream for a matrix. */
export function buildTimeframeViews(matrix: TimeframeMatrix, ltfCandles: Candle[]) {
  return {
    ltf: ltfCandles,
    mtf: aggregateCandles(ltfCandles, tfRatio(matrix.ltf, matrix.mtf)),
    htf: aggregateCandles(ltfCandles, tfRatio(matrix.ltf, matrix.htf)),
  };
}


/** Median provider bar interval, used to exclude still-forming candles. */
const candleIntervalCache = new WeakMap<Candle[], number>();
export function barInterval(candles: Candle[], timeframe?: Timeframe): number {
  const cached = candleIntervalCache.get(candles);
  if (cached !== undefined) return cached;
  const fallback = timeframe ? timeframeDurationMs(timeframe) : 0;
  if (candles.length < 3) return fallback;
  const diffs: number[] = [];
  for (let i = 1; i < Math.min(candles.length, 50); i++) diffs.push(candles[i].ts - candles[i - 1].ts);
  diffs.sort((a, b) => a - b);
  const measured = diffs[diffs.length >> 1] ?? 0;
  if (measured > 0) {
    candleIntervalCache.set(candles, measured);
    return measured;
  }
  return fallback;
}

/** Return only provider candles whose full bar-close boundary is at or before cutoff. */
export function closedUpTo(candles: Candle[] | undefined, cutoff: number, timeframe?: Timeframe): Candle[] | undefined {
  if (!candles?.length) return undefined;
  const interval = barInterval(candles, timeframe);
  let lo = 0;
  let hi = candles.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].ts + interval <= cutoff + 1) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 ? candles.slice(0, lo) : undefined;
}

/** Exclusive close boundary of a candle whose timestamp is its open time. */
export function closedLtfCandleCutoff(candle: Candle, timeframe: Timeframe): number {
  return candle.ts + timeframeDurationMs(timeframe);
}
