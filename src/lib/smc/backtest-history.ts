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
  // Sort and deduplicate provider observations only; no missing timestamps are filled.
  const normalize = (items: Candle[]) => {
    const byTimestamp = new Map<number, Candle>();
    for (const candle of items) {
      if (Number.isFinite(candle.ts)) byTimestamp.set(candle.ts, candle);
    }
    return [...byTimestamp.values()].sort((a, b) => a.ts - b.ts);
  };
  const nativeStreams = [ltf, ...supporting].map(normalize);
  if (nativeStreams.some((items) => items.length < 2)) return undefined;
  const [nativeLtf, ...nativeSupporting] = nativeStreams;

  const from = Math.max(...nativeStreams.map((items) => items[0].ts));
  const to = Math.min(...nativeStreams.map((items) => items[items.length - 1].ts));
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return undefined;

  const firstSharedLtfIndex = nativeLtf.findIndex((candle) => candle.ts >= from);
  if (firstSharedLtfIndex < 0) return undefined;
  const ltfStart = Math.max(0, firstSharedLtfIndex - Math.max(0, warmupBars));
  const candles = nativeLtf.slice(ltfStart).filter((candle) => candle.ts <= to);
  const alignedSupporting = nativeSupporting.map((items) => items.filter((candle) => candle.ts <= to));
  if (candles.length < 2 || alignedSupporting.some((items) => items.length < 2)) return undefined;

  return {
    candles,
    supporting: alignedSupporting,
    from,
    to,
    coverageDays: (to - from) / 86_400_000,
  };
}
