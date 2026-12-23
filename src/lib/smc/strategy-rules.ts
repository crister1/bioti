import type { Candle, Direction } from "./types";
import { findSwings } from "./liquidity";

export interface DirectionalFibCheck {
  valid: boolean;
  level: number;
  boundary: number;
  zone: "DISCOUNT" | "PREMIUM" | "OUTSIDE";
}

/**
 * Strategy fib gate: normalize the external dealing range from low=0 to high=1.
 * LONG must be strictly below 30%; SHORT must be strictly above 70%.
 */
export function checkDirectionalFibZone(
  price: number,
  swingHigh: number,
  swingLow: number,
  direction: Direction,
): DirectionalFibCheck {
  const range = swingHigh - swingLow;
  if (
    !Number.isFinite(price) || !Number.isFinite(swingHigh) ||
    !Number.isFinite(swingLow) || swingLow <= 0 || range <= 0
  ) {
    return { valid: false, level: NaN, boundary: direction === "LONG" ? 0.3 : 0.7, zone: "OUTSIDE" };
  }
  const level = (price - swingLow) / range;
  const valid = direction === "LONG" ? level < 0.3 : level > 0.7;
  return {
    valid,
    level,
    boundary: direction === "LONG" ? 0.3 : 0.7,
    zone: level < 0.3 ? "DISCOUNT" : level > 0.7 ? "PREMIUM" : "OUTSIDE",
  };
}

export interface EngulfingPoiEntry {
  index: number;
  ts: number;
  entryPrice: number;
  candleHigh: number;
  candleLow: number;
}

/**
 * First closed directional candle after the CHoCH whose full wick range covers
 * the POI and whose close reclaims/breaks its far edge. Entry is its exact 50%
 * high-low midpoint. This is intentionally chronological (never the latest candle).
 */
export function findFirstPoiEngulfingEntry(
  candles: Candle[],
  direction: Direction,
  poiHigh: number,
  poiLow: number,
  fromIndex: number,
): EngulfingPoiEntry | null {
  if (
    !Number.isFinite(poiHigh) || !Number.isFinite(poiLow) ||
    poiHigh <= poiLow || !Number.isInteger(fromIndex)
  ) return null;
  for (let i = Math.max(0, fromIndex); i < candles.length; i++) {
    const c = candles[i];
    const directional = direction === "LONG" ? c.close > c.open : c.close < c.open;
    const spansPoi = c.low <= poiLow && c.high >= poiHigh;
    const closesBeyondPoi = direction === "LONG" ? c.close > poiHigh : c.close < poiLow;
    if (!directional || !spansPoi || !closesBeyondPoi) continue;
    return {
      index: i,
      ts: c.ts,
      entryPrice: (c.high + c.low) / 2,
      candleHigh: c.high,
      candleLow: c.low,
    };
  }
  return null;
}

export interface PostBosLiquiditySweep {
  required: boolean;
  swept: boolean;
  level?: number;
  pivotTs?: number;
  sweepTs?: number;
  detail: string;
}

/**
 * After a bullish BOS, the first confirmed swing low is the required SSL pool;
 * after a bearish BOS, the first confirmed swing high is the required BSL pool.
 * The first pivot is never skipped in favour of a later, easier-to-sweep pivot.
 */
export function evaluateFirstPostBosLiquiditySweep(
  candles: Candle[],
  direction: Direction,
  bosIndex: number | undefined,
): PostBosLiquiditySweep {
  if (bosIndex == null || !Number.isInteger(bosIndex) || bosIndex < 0 || bosIndex >= candles.length) {
    return { required: true, swept: false, detail: "Waiting for a confirmed directional BOS" };
  }
  const { highs, lows } = findSwings(candles);
  const pivots = (direction === "LONG" ? lows : highs).filter((i) => i > bosIndex);
  if (!pivots.length) {
    return {
      required: true,
      swept: false,
      detail: direction === "LONG"
        ? "Waiting for the first confirmed post-BOS swing low (SSL)"
        : "Waiting for the first confirmed post-BOS swing high (BSL)",
    };
  }
  const pivotIndex = pivots[0];
  const level = direction === "LONG" ? candles[pivotIndex].low : candles[pivotIndex].high;
  const tolerance = 0.1 * Math.pow(10, Math.floor(Math.log10(Math.max(level, Number.MIN_VALUE))) - 4);
  for (let i = pivotIndex + 3; i < candles.length; i++) {
    const swept = direction === "LONG"
      ? candles[i].low < level - tolerance
      : candles[i].high > level + tolerance;
    if (swept) {
      return {
        required: true,
        swept: true,
        level,
        pivotTs: candles[pivotIndex].ts,
        sweepTs: candles[i].ts,
        detail: direction === "LONG" ? "First post-BOS SSL swept" : "First post-BOS BSL swept",
      };
    }
  }
  return {
    required: true,
    swept: false,
    level,
    pivotTs: candles[pivotIndex].ts,
    detail: direction === "LONG"
      ? "First post-BOS swing low is still unswept (SSL)"
      : "First post-BOS swing high is still unswept (BSL)",
  };
}

/** Latest confirmed external swing pair on the execution timeframe. */
export function resolveDirectionalSwingRange(
  candles: Candle[],
  direction: Direction,
): { high: number; low: number } | null {
  if (candles.length < 10) return null;
  const { highs, lows } = findSwings(candles);
  const current = candles[candles.length - 1].close;
  if (direction === "LONG") {
    for (let hi = highs.length - 1; hi >= 0; hi--) {
      const highIndex = highs[hi];
      const lowIndex = [...lows].reverse().find((i) => i < highIndex);
      if (lowIndex == null) continue;
      const high = candles[highIndex].high;
      const low = candles[lowIndex].low;
      if (high > low && current >= low && current <= high) return { high, low };
    }
  } else {
    for (let lo = lows.length - 1; lo >= 0; lo--) {
      const lowIndex = lows[lo];
      const highIndex = [...highs].reverse().find((i) => i < lowIndex);
      if (highIndex == null) continue;
      const high = candles[highIndex].high;
      const low = candles[lowIndex].low;
      if (high > low && current >= low && current <= high) return { high, low };
    }
  }
  return null;
}
