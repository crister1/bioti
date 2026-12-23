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
export interface SweepPOIBounds { obHigh: number; obLow: number; poiCreatedTs?: number; protectedLevel?: number; }

export function detectLiquiditySweep(candles: Candle[], direction: Direction, poi?: SweepPOIBounds): SweepResult {
  if (candles.length < 20) return { swept: false, message: "Insufficient candles" };
  const { highs, lows } = findSwings(candles);

  // The confirmed protected external level is the primary liquidity reference.
  // A wick touch/penetration that closes back inside is the sweep event; it need
  // not form a second, separate fractal pivot to be recognized.
  if (poi?.protectedLevel != null && Number.isFinite(poi.protectedLevel)) {
    for (let i = candles.length - 1; i >= 0; i--) {
      const c = candles[i];
      if (poi.poiCreatedTs != null && c.ts < poi.poiCreatedTs) continue;
      const level = poi.protectedLevel;
      const reclaimed = direction === "LONG"
        ? c.low <= level && c.close > level
        : c.high >= level && c.close < level;
      if (!reclaimed) continue;
      const opposite = direction === "SHORT" ? lows : highs;
      const minorIdx = opposite.filter((o) => o < i).at(-1);
      const preRaidMinor = minorIdx == null ? undefined
        : direction === "SHORT" ? candles[minorIdx].low : candles[minorIdx].high;
      return {
        swept: true,
        price: direction === "SHORT" ? c.high : c.low,
        level,
        index: i,
        preRaidMinor,
        message: `${direction === "LONG" ? "protected low" : "protected high"} swept by wick @ ${(direction === "SHORT" ? c.high : c.low).toFixed(4)}`,
      };
    }
  }

  const anchors = (direction === "SHORT" ? highs : lows).filter((index) => {
    const level = direction === "SHORT" ? candles[index].high : candles[index].low;
    if (!poi) return true;
    // LONGs must raid sell-side liquidity below demand; SHORTs must raid
    // buy-side liquidity above supply. A pool inside the OB is not eligible.
    return direction === "LONG" ? level < poi.obLow : level > poi.obHigh;
  });
  if (anchors.length === 0) return { swept: false, message: poi
    ? `No confirmed ${direction === "LONG" ? "SSL below" : "BSL above"} the selected OB`
    : "No liquidity boundary mapped yet" };

  // Walk anchors newest-first; the most recent raid wins.
  for (let a = anchors.length - 1; a >= 0; a--) {
    const anchorIdx = anchors[a];
    const level = direction === "SHORT" ? candles[anchorIdx].high : candles[anchorIdx].low;
    for (let i = anchorIdx + 1; i < candles.length; i++) {
      const c = candles[i];
      const raided = direction === "SHORT" ? c.high > level && c.close <= level : c.low < level && c.close >= level;
      if (!raided || (poi?.poiCreatedTs != null && c.ts < poi.poiCreatedTs)) continue;
      // The exact minor swing that immediately preceded and led to the raid.
      const opposite = direction === "SHORT" ? lows : highs;
      const minorIdx = opposite.filter((o) => o < i).at(-1);
      const preRaidMinor = minorIdx == null ? undefined : direction === "SHORT" ? candles[minorIdx].low : candles[minorIdx].high;
      return {
        swept: true,
        price: direction === "SHORT" ? c.high : c.low,
        level,
        index: i,
        preRaidMinor,
        message: `${direction === "SHORT" ? "BSL above OB" : "SSL below OB"} raided @ ${(direction === "SHORT" ? c.high : c.low).toFixed(4)}`,
      };
    }
  }
  return { swept: false, message: "Whales haven't raided the honey pot yet" };
}