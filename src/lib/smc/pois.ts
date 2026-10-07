import type { Candle, Direction, POI, OrderBlock, FairValueGap } from "./types";

/**
 * Order Block = last opposing candle before an impulse that closes past it.
 *
 * Rule 6 (Invalidation / Mean Threshold): the zone is discarded the moment any later
 * candle CLOSES past the 50% midpoint of candle i's BODY — below it for bullish
 * zones, above it for bearish zones.
 */
export function detectOrderBlock(candles: Candle[], direction: Direction): OrderBlock | null {
  for (let i = candles.length - 3; i > 3; i--) {
    const impulse = candles[i + 1];
    const prev = candles[i];
    const isOB =
      direction === "LONG"
        ? prev.close < prev.open && impulse.close > impulse.open && impulse.close > prev.high
        : prev.close > prev.open && impulse.close < impulse.open && impulse.close < prev.low;
    if (!isOB) continue;

    // 50% midpoint of candle i's BODY = the mean threshold.
    const meanThreshold = (prev.open + prev.close) / 2;
    let invalidated = false;
    for (let j = i + 1; j < candles.length; j++) {
      const c = candles[j];
      if (direction === "LONG" ? c.close < meanThreshold : c.close > meanThreshold) { invalidated = true; break; }
    }
    if (invalidated) continue;

    return { high: prev.high, low: prev.low, mid: meanThreshold, direction, ts: prev.ts };
  }
  return null;
}

export function detectFVG(candles: Candle[], direction: Direction): FairValueGap | null {
  for (let i = candles.length - 2; i > 2; i--) {
    const a = candles[i - 1];
    const c = candles[i + 1];
    if (direction === "LONG" && c.low > a.high) return { high: c.low, low: a.high, mid: (c.low + a.high) / 2, direction, ts: candles[i].ts };
    if (direction === "SHORT" && c.high < a.low) return { high: a.low, low: c.high, mid: (a.low + c.high) / 2, direction, ts: candles[i].ts };
  }
  return null;
}

export function buildPOI(candles: Candle[], direction: Direction): POI {
  const ob = detectOrderBlock(candles, direction);
  const fvg = detectFVG(candles, direction) ?? undefined;
  if (!ob) return { ob: { high: 0, low: 0, mid: 0, direction, ts: 0 }, status: "PENDING", label: direction === "LONG" ? "Protected Low" : "Protected High" };
  const inducementPrice = direction === "LONG" ? ob.high * 1.001 : ob.low * 0.999;
  return { ob, fvg, status: "VALID_PROTECTED", label: direction === "LONG" ? "Protected Low" : "Protected High", inducementPrice };
}