import type { Candle, Direction } from "./types";
import { findSwings } from "./liquidity";

export interface SweepResult {
  swept: boolean;
  /** Extreme of the sweeping wick. */
  price?: number;
  /** The liquidity level that was raided (pre-raid boundary). */
  level?: number;
  /** Index of the sweeping candle inside the supplied array. */
  index?: number;
  /** The exact minor swing that immediately preceded the raid (CHoCH reference). */
  preRaidMinor?: number;
  message: string;
}

/**
 * MODE-INDEPENDENT liquidity sweep (Signature A).
 * Wick-only raid: the wick punches past the boundary, the BODY closes back inside.
 * Identical logic for strict and frequency mode — only the CHoCH confirmation differs.
 *
 * SHORT bias => raid of buy-side liquidity (a prior swing HIGH).
 * LONG  bias => raid of sell-side liquidity (a prior swing LOW).
 */
export function detectLiquiditySweep(candles: Candle[], direction: Direction): SweepResult {
  if (candles.length < 20) return { swept: false, message: "Insufficient candles" };
  const { highs, lows } = findSwings(candles);
  const anchors = direction === "SHORT" ? highs : lows;
  if (anchors.length === 0) return { swept: false, message: "No liquidity boundary mapped yet" };

  // Search raid candles newest-first. For the same candle, prefer the newest
  // qualifying anchor. This makes "most recent raid wins" chronological rather
  // than accidentally prioritizing the newest anchor's older historical raid.
  const opposite = direction === "SHORT" ? lows : highs;
  for (let i = candles.length - 1; i >= 0; i--) {
    const c = candles[i];
    for (let a = anchors.length - 1; a >= 0; a--) {
      const anchorIdx = anchors[a];
      if (anchorIdx >= i) continue;
      const level = direction === "SHORT" ? candles[anchorIdx].high : candles[anchorIdx].low;
      const raided = direction === "SHORT"
        ? c.high > level && c.close <= level
        : c.low < level && c.close >= level;
      if (!raided) continue;

      // Exact minor swing immediately preceding this raid.
      let lo = 0;
      let hi = opposite.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (opposite[mid] < i) lo = mid + 1;
        else hi = mid;
      }
      const minorIdx = lo > 0 ? opposite[lo - 1] : -1;
      const preRaidMinor = minorIdx < 0 ? undefined
        : direction === "SHORT" ? candles[minorIdx].low : candles[minorIdx].high;
      return {
        swept: true,
        price: direction === "SHORT" ? c.high : c.low,
        level,
        index: i,
        preRaidMinor,
        message: `${direction === "SHORT" ? "BSL" : "SSL"} raided @ ${(direction === "SHORT" ? c.high : c.low).toFixed(4)}`,
      };
    }
  }
  return { swept: false, message: "Whales haven't raided the honey pot yet" };
}