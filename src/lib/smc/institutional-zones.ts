import { Candle, Direction } from "./types";
import { findSwings } from "./liquidity";
import { InstitutionalOB, BreakerBlock, InversionFVG, UnicornZone } from "./institutional-types";

function sweepTolerance(price: number): number {
  if (!(price > 0) || !Number.isFinite(price)) return 0.00001;
  const pipSize = Math.pow(10, Math.floor(Math.log10(price)) - 4);
  return pipSize * 0.1;
}

export interface ObLifecycleAssessment {
  tapCount: number;
  isMitigated: boolean;
  isInvalidated: boolean;
  isSpent: boolean;
}

/** Count distinct visits, not every consecutive candle that remains inside the zone.
 * Rule 6 invalidation is a body close through the zone's 50% body mean threshold.
 */
export function assessObLifecycle(
  candles: Candle[],
  fromIndex: number,
  direction: Direction,
  high: number,
  low: number,
  midpoint: number,
): ObLifecycleAssessment {
  let tapCount = 0;
  let isMitigated = false;
  let isInvalidated = false;
  let wasInside = false;
  for (let i = fromIndex; i < candles.length; i++) {
    const c = candles[i];
    const inside = c.low <= high && c.high >= low;
    if (inside && !wasInside) {
      tapCount++;
      isMitigated = true;
    }
    wasInside = inside;
    if (direction === "LONG" ? c.close < midpoint : c.close > midpoint) {
      isInvalidated = true;
      break;
    }
  }
  return { tapCount, isMitigated, isInvalidated, isSpent: tapCount > 1 || isInvalidated };
}

/**
 * An FVG is mitigated once a later candle trades back into its price interval.
 * The formation candle itself is excluded; callers pass the first candle after C3.
 */
export function isFvgMitigated(
  candles: Candle[],
  fromIndex: number,
  top: number,
  bottom: number,
): boolean {
  if (!Number.isFinite(top) || !Number.isFinite(bottom) || top <= bottom) return true;
  for (let i = Math.max(0, fromIndex); i < candles.length; i++) {
    // A wick must penetrate the open interval. Merely touching either FVG
    // boundary is not a mitigation.
    if (candles[i].low < top && candles[i].high > bottom) return true;
  }
  return false;
}

/** Return the newest confirmed swing that has not been swept before this candidate origin. */
function latestFreshSweepPivot(
  candles: Candle[],
  pivots: number[],
  confirmationLimit: number,
  direction: Direction,
): { index: number; level: number } | null {
  for (let p = pivots.length - 1; p >= 0; p--) {
    const index = pivots[p];
    if (index > confirmationLimit) continue;
    const level = direction === "LONG" ? candles[index].low : candles[index].high;
    const tolerance = sweepTolerance(level);
    let sweptEarlier = false;
    for (let k = index + 1; k < confirmationLimit + 3; k++) {
      if (direction === "LONG"
        ? candles[k].low <= level - tolerance
        : candles[k].high >= level + tolerance) {
        sweptEarlier = true;
        break;
      }
    }
    if (!sweptEarlier) return { index, level };
  }
  return null;
}

/** Return the newest confirmed opposing swing whose body-close BOS has not happened yet. */
function latestUnbrokenBosPivot(
  candles: Candle[],
  pivots: number[],
  confirmationLimit: number,
  direction: Direction,
): { index: number; level: number } | null {
  for (let p = pivots.length - 1; p >= 0; p--) {
    const index = pivots[p];
    if (index > confirmationLimit) continue;
    const level = direction === "LONG" ? candles[index].high : candles[index].low;
    let brokenEarlier = false;
    for (let k = index + 1; k < confirmationLimit + 4; k++) {
      if (direction === "LONG" ? candles[k].close > level : candles[k].close < level) {
        brokenEarlier = true;
        break;
      }
    }
    if (!brokenEarlier) return { index, level };
  }
  return null;
}

/**
 * Validates Order Blocks per institutional anatomy:
 * 1. Preceding Liquidity Sweep (≥ 0.1 pip)
 * 2. Unmitigated 3-Candle FVG (Displacement Imbalance)
 * 3. Body-Close BOS
 * 4. Single-Tap Exhaustion Rule (1st tap valid, 2nd tap spent)
 */
export function detectInstitutionalOBs(candles: Candle[], direction: Direction): InstitutionalOB[] {
  const obs: InstitutionalOB[] = [];
  if (candles.length < 8) return obs;

  // Use confirmed fractal pivots, not the immediately preceding candle, as liquidity
  // and BOS references. A pivot is only available after its two right-hand candles close.
  const { highs, lows } = findSwings(candles);
  for (let i = 2; i < candles.length - 2; i++) {
    const confirmationLimit = i - 3;
    const obCandle = candles[i];
    if (direction === "LONG") {
      // A bullish OB must be the final bearish candle before bullish displacement.
      // C2 must continue in the displacement direction; otherwise it is a later
      // opposing candle and the candidate OB is not the final bearish origin.
      if (
        obCandle.close >= obCandle.open ||
        candles[i + 1].close <= candles[i + 1].open
      ) continue;

      // The origin candle itself must be the first wick sweep of a still-fresh
      // confirmed sell-side pool. A previously raided pivot cannot be reused.
      const sweepPivot = latestFreshSweepPivot(candles, lows, confirmationLimit, "LONG");
      const bosPivot = latestUnbrokenBosPivot(candles, highs, confirmationLimit, "LONG");
      if (!sweepPivot || !bosPivot || obCandle.low > sweepPivot.level - sweepTolerance(sweepPivot.level)) continue;

      const candleAfter = candles[i + 2];
      if (candleAfter.low <= obCandle.high) continue;
      // The bullish FVG is the gap between C1 high and C3 low. Any later
      // trade back into that interval spends the FVG and disqualifies this OB.
      if (isFvgMitigated(candles, i + 3, candleAfter.low, obCandle.high)) continue;

      // BOS must body-close beyond the last confirmed opposing swing high.
      let bosIdx = -1;
      const bosLevel = bosPivot.level;
      for (let k = i + 1; k < Math.min(i + 8, candles.length); k++) {
        if (candles[k].close > bosLevel) {
          bosIdx = k;
          break;
        }
      }
      if (bosIdx < 0) continue;

      const obHigh = obCandle.high;
      const obLow = obCandle.low;
      const bodyMean = (obCandle.open + obCandle.close) / 2;
      // Lifecycle starts immediately after the origin candle, not after BOS:
      // a pre-confirmation midpoint close invalidates the candidate and an early
      // mitigation must not be erased by waiting for structural confirmation.
      const lifecycle = assessObLifecycle(candles, i + 1, "LONG", obHigh, obLow, bodyMean);
      obs.push({
        id: `OB_BULL_${obCandle.ts}`,
        direction: "LONG",
        candle: obCandle,
        high: obHigh,
        low: obLow,
        open: obCandle.open,
        close: obCandle.close,
        midpoint: (obHigh + obLow) / 2,
        hasSweep: true,
        sweepPrice: obCandle.low,
        fvg: {
          top: candleAfter.low,
          bottom: obCandle.high,
          midpoint: (candleAfter.low + obCandle.high) / 2,
        },
        bosCandleIndex: bosIdx,
        tapCount: lifecycle.tapCount,
        isMitigated: lifecycle.isMitigated,
        isSpent: lifecycle.isSpent,
        isValid: !lifecycle.isSpent,
      });
    } else {
      // A bearish OB must be the final bullish candle before bearish displacement.
      // C2 must continue in the displacement direction; otherwise it is a later
      // opposing candle and the candidate OB is not the final bullish origin.
      if (
        obCandle.close <= obCandle.open ||
        candles[i + 1].close >= candles[i + 1].open
      ) continue;

      // Mirror the bullish rule: only the first raid of a fresh buy-side pool
      // can establish this bearish OB, and BOS must target an unbroken swing low.
      const sweepPivot = latestFreshSweepPivot(candles, highs, confirmationLimit, "SHORT");
      const bosPivot = latestUnbrokenBosPivot(candles, lows, confirmationLimit, "SHORT");
      if (!sweepPivot || !bosPivot || obCandle.high < sweepPivot.level + sweepTolerance(sweepPivot.level)) continue;

      const candleAfter = candles[i + 2];
      if (candleAfter.high >= obCandle.low) continue;
      // The bearish FVG is the gap between C3 high and C1 low. Any later
      // trade back into that interval spends the FVG and disqualifies this OB.
      if (isFvgMitigated(candles, i + 3, obCandle.low, candleAfter.high)) continue;

      // BOS must body-close beyond the last confirmed opposing swing low.
      let bosIdx = -1;
      const bosLevel = bosPivot.level;
      for (let k = i + 1; k < Math.min(i + 8, candles.length); k++) {
        if (candles[k].close < bosLevel) {
          bosIdx = k;
          break;
        }
      }
      if (bosIdx < 0) continue;

      const obHigh = obCandle.high;
      const obLow = obCandle.low;
      const bodyMean = (obCandle.open + obCandle.close) / 2;
      // Mirror the bullish lifecycle: pre-BOS invalidation/mitigation still counts.
      const lifecycle = assessObLifecycle(candles, i + 1, "SHORT", obHigh, obLow, bodyMean);
      obs.push({
        id: `OB_BEAR_${obCandle.ts}`,
        direction: "SHORT",
        candle: obCandle,
        high: obHigh,
        low: obLow,
        open: obCandle.open,
        close: obCandle.close,
        midpoint: (obHigh + obLow) / 2,
        hasSweep: true,
        sweepPrice: obCandle.high,
        fvg: {
          top: obCandle.low,
          bottom: candleAfter.high,
          midpoint: (obCandle.low + candleAfter.high) / 2,
        },
        bosCandleIndex: bosIdx,
        tapCount: lifecycle.tapCount,
        isMitigated: lifecycle.isMitigated,
        isSpent: lifecycle.isSpent,
        isValid: !lifecycle.isSpent,
      });
    }
  }

  return obs.filter((o) => o.isValid);
}

/**
 * Breakers & Inversion FVGs
 */
export function detectBreakersAndIFVG(
  candles: Candle[],
  direction: Direction,
  failedOBs: InstitutionalOB[] = []
): { breakers: BreakerBlock[]; ifvgs: InversionFVG[]; unicorns: UnicornZone[] } {
  const breakers: BreakerBlock[] = [];
  const ifvgs: InversionFVG[] = [];
  const unicorns: UnicornZone[] = [];

  // Diagrams 7 & 8: Detect Inversion FVGs (FVGs body-closed through in reverse)
  if (candles.length >= 5) {
    for (let i = 2; i < candles.length - 2; i++) {
      const cPrev = candles[i - 1];
      const cNext = candles[i + 1];

      // Bearish FVG inverted to Bullish support
      if (direction === "LONG" && cPrev.low > cNext.high) {
        const fvgTop = cPrev.low;
        const fvgBottom = cNext.high;
        // Check if any subsequent candle body-closed cleanly above the FVG top
        for (let j = i + 2; j < candles.length; j++) {
          if (candles[j].close > fvgTop) {
            ifvgs.push({
              id: `IFVG_BULL_${candles[i].ts}`,
              direction: "LONG",
              high: fvgTop,
              low: fvgBottom,
              midpoint: (fvgTop + fvgBottom) / 2,
              brokenAtTs: candles[j].ts,
              mitigated: false,
            });
            break;
          }
        }
      }

      // Bullish FVG inverted to Bearish resistance
      if (direction === "SHORT" && cNext.low > cPrev.high) {
        const fvgTop = cNext.low;
        const fvgBottom = cPrev.high;
        // Check if any subsequent candle body-closed cleanly below the FVG bottom
        for (let j = i + 2; j < candles.length; j++) {
          if (candles[j].close < fvgBottom) {
            ifvgs.push({
              id: `IFVG_BEAR_${candles[i].ts}`,
              direction: "SHORT",
              high: fvgTop,
              low: fvgBottom,
              midpoint: (fvgTop + fvgBottom) / 2,
              brokenAtTs: candles[j].ts,
              mitigated: false,
            });
            break;
          }
        }
      }
    }
  }

  // Diagrams 7 & 8: Breakers & Unicorn Model (Breaker + FVG overlap)
  for (const fob of failedOBs) {
    if (fob.direction !== direction) {
      const breakerHigh = fob.high;
      const breakerLow = fob.low;
      const breaker: BreakerBlock = {
        id: `BRK_${fob.id}`,
        direction,
        high: breakerHigh,
        low: breakerLow,
        midpoint: (breakerHigh + breakerLow) / 2,
        originOB: fob,
        flippedAtTs: fob.candle.ts,
        mitigated: false,
      };
      breakers.push(breaker);

      if (fob.fvg) {
        const overlapTop = Math.min(breakerHigh, fob.fvg.top);
        const overlapBottom = Math.max(breakerLow, fob.fvg.bottom);
        if (overlapTop > overlapBottom) {
          unicorns.push({
            direction,
            high: overlapTop,
            low: overlapBottom,
            breaker,
            fvg: fob.fvg,
          });
        }
      }
    }
  }

  return { breakers, ifvgs, unicorns };
}
