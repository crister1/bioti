import type { Candle } from "./types";

export interface NativeHistoryAlignment {
  /** LTF includes up to 200 native warm-up bars before the shared test window. */
  candles: Candle[];
  /** Supporting streams retain older native bars for warm-up and stop at shared end. */
  supporting: Candle[][];
  from: number;
  to: number;
  coverageDays: number;
}

/**
 * Aligns provider-native streams to their genuine shared time window.
 * Never resamples, interpolates, pads, or creates candles.
 */
export function alignNativeBacktestHistory(
  ltf: Candle[],
  supporting: Candle[][],
  warmupBars = 200,
): NativeHistoryAlignment | undefined {
  const streams = [ltf, ...supporting];
  if (streams.some((items) => items.length < 2)) return undefined;

  const from = Math.max(...streams.map((items) => items[0].ts));
  const to = Math.min(...streams.map((items) => items[items.length - 1].ts));
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return undefined;

  const firstSharedLtfIndex = ltf.findIndex((candle) => candle.ts >= from);
  if (firstSharedLtfIndex < 0) return undefined;
  const ltfStart = Math.max(0, firstSharedLtfIndex - Math.max(0, warmupBars));
  const candles = ltf.slice(ltfStart).filter((candle) => candle.ts <= to);
  const alignedSupporting = supporting.map((items) => items.filter((candle) => candle.ts <= to));
  if (candles.length < 2 || alignedSupporting.some((items) => items.length < 2)) return undefined;

  return {
    candles,
    supporting: alignedSupporting,
    from,
    to,
    coverageDays: (to - from) / 86_400_000,
  };
}
