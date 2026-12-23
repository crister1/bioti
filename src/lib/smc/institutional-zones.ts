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

/** Count distinct visits for diagnostics. Taps do not consume a POI; only a source-timeframe
 * close strictly beyond the full zone boundary invalidates it. Trade execution is tracked separately.
 */
export function assessObLifecycle(
  candles: Candle[],
  fromIndex: number,
  direction: Direction,
  high: number,
  low: number,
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
    if (direction === "LONG" ? c.close < low : c.close > high) {
      isInvalidated = true;
      break;
    }
  }
  return { tapCount, isMitigated, isInvalidated, isSpent: isInvalidated };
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
    // Any intersection with the FVG, including a boundary touch, counts as mitigation.
    if (candles[i].low <= top && candles[i].high >= bottom) return true;
  }
  return false;
}

/**
 * Validates Order Blocks per institutional anatomy:
 * 1. Preceding Liquidity Sweep (≥ 0.1 pip)
 * 2. Unmitigated 3-Candle FVG (Displacement Imbalance)
 * 3. Body-Close BOS
 * 4. Source-timeframe boundary invalidation; repeated taps remain active until execution consumption.
 */
export function detectInstitutionalOBs(candles: Candle[], direction: Direction): InstitutionalOB[] {
  const obs: InstitutionalOB[] = [];
  if (candles.length < 8) return obs;

  // Use confirmed fractal pivots, not the immediately preceding candle, as liquidity
  // and BOS references. A pivot is only available after its two right-hand candles close.
  const { highs, lows } = findSwings(candles);
  let highCursor = 0;
  let lowCursor = 0;
  let confirmedHigh = -1;
  let confirmedLow = -1;
  let confirmedHighSwept = false;
  let confirmedLowSwept = false;
  let confirmedHighBroken = false;
  let confirmedLowBroken = false;

  for (let i = 2; i < candles.length - 2; i++) {
    const confirmationLimit = i - 3;
    // Apply the prior closed candle to pivots that were already confirmed then.
    // A newly confirmed pivot's two right-hand candles cannot have swept it.
    const previousCandle = candles[i - 1];
    if (confirmedHigh >= 0) {
      const highLevel = candles[confirmedHigh].high;
      if (previousCandle.high >= highLevel + sweepTolerance(highLevel)) confirmedHighSwept = true;
      if (previousCandle.close > highLevel) confirmedHighBroken = true;
    }
    if (confirmedLow >= 0) {
      const lowLevel = candles[confirmedLow].low;
      if (previousCandle.low <= lowLevel - sweepTolerance(lowLevel)) confirmedLowSwept = true;
      if (previousCandle.close < lowLevel) confirmedLowBroken = true;
    }

    // Keep the most recent confirmed pivots and their lifecycle flags in one
    // forward pass. This preserves linear scan cost inside the historical engine.
    while (highCursor < highs.length && highs[highCursor] <= confirmationLimit) {
      confirmedHigh = highs[highCursor++];
      confirmedHighSwept = false;
      confirmedHighBroken = false;
    }
    while (lowCursor < lows.length && lows[lowCursor] <= confirmationLimit) {
      confirmedLow = lows[lowCursor++];
      confirmedLowSwept = false;
      confirmedLowBroken = false;
    }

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
      if (
        confirmedLow < 0 || confirmedHigh < 0 ||
        confirmedLowSwept || confirmedHighBroken ||
        obCandle.low > candles[confirmedLow].low - sweepTolerance(candles[confirmedLow].low) ||
        obCandle.close > candles[confirmedHigh].high
      ) continue;

      const candleAfter = candles[i + 2];
      if (candleAfter.low <= obCandle.high) continue;
      // The bullish FVG is the gap between C1 high and C3 low. Any later
      // trade back into that interval spends the FVG and disqualifies this OB.
      if (isFvgMitigated(candles, i + 3, candleAfter.low, obCandle.high)) continue;

      // BOS must body-close beyond the last confirmed opposing swing high.
      let bosIdx = -1;
      const bosLevel = candles[confirmedHigh].high;
      for (let k = i + 1; k < Math.min(i + 8, candles.length); k++) {
        if (candles[k].close > candles[k].open && candles[k].close > bosLevel &&
            candles[k + 1]?.close > bosLevel) {
          bosIdx = k;
          break;
        }
      }
      if (bosIdx < 0) continue;

      const obHigh = obCandle.high;
      const obLow = obCandle.low;
      // Lifecycle starts immediately after the origin candle, not after BOS:
      // a pre-confirmation close beyond the full boundary invalidates the candidate,
      // and an early tap must not be erased by waiting for structural confirmation.
      const lifecycle = assessObLifecycle(candles, i + 1, "LONG", obHigh, obLow);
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
      if (
        confirmedHigh < 0 || confirmedLow < 0 ||
        confirmedHighSwept || confirmedLowBroken ||
        obCandle.high < candles[confirmedHigh].high + sweepTolerance(candles[confirmedHigh].high) ||
        obCandle.close < candles[confirmedLow].low
      ) continue;

      const candleAfter = candles[i + 2];
      if (candleAfter.high >= obCandle.low) continue;
      // The bearish FVG is the gap between C3 high and C1 low. Any later
      // trade back into that interval spends the FVG and disqualifies this OB.
      if (isFvgMitigated(candles, i + 3, obCandle.low, candleAfter.high)) continue;

      // BOS must body-close beyond the last confirmed opposing swing low.
      let bosIdx = -1;
      const bosLevel = candles[confirmedLow].low;
      for (let k = i + 1; k < Math.min(i + 8, candles.length); k++) {
        if (candles[k].close < candles[k].open && candles[k].close < bosLevel &&
            candles[k + 1]?.close < bosLevel) {
          bosIdx = k;
          break;
        }
      }
      if (bosIdx < 0) continue;

      const obHigh = obCandle.high;
      const obLow = obCandle.low;
      // Mirror the bullish lifecycle: pre-BOS invalidation/mitigation still counts.
      const lifecycle = assessObLifecycle(candles, i + 1, "SHORT", obHigh, obLow);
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

  // A failed OB becomes a breaker only after a source-timeframe close
  // through its far boundary followed by a retest that rejects the zone
  // from the opposite side. Failure alone is not role-reversal confirmation.
  for (const fob of failedOBs) {
    if (fob.direction === direction) continue;
    const originIndex = candles.findIndex((c) => c.ts === fob.candle.ts);
    if (originIndex < 0) continue;

    let flippedAtIndex = -1;
    for (let i = originIndex + 1; i < candles.length; i++) {
      const closeThrough = direction === "LONG"
        ? candles[i].close > fob.high
        : candles[i].close < fob.low;
      if (closeThrough) {
        flippedAtIndex = i;
        break;
      }
    }
    if (flippedAtIndex < 0) continue;

    let confirmedAtIndex = -1;
    for (let i = flippedAtIndex + 1; i < candles.length; i++) {
      const retestsZone = candles[i].low <= fob.high && candles[i].high >= fob.low;
      const rejectsFromNewSide = direction === "LONG"
        ? candles[i].close > fob.high
        : candles[i].close < fob.low;
      if (retestsZone && rejectsFromNewSide) {
        confirmedAtIndex = i;
        break;
      }
    }
    if (confirmedAtIndex < 0) continue;

    // A confirmed breaker remains active only while the new role holds.
    // A later source-timeframe close through the opposite boundary invalidates it.
    let invalidatedAfterConfirmation = false;
    for (let i = confirmedAtIndex + 1; i < candles.length; i++) {
      const closedBackThrough = direction === "LONG"
        ? candles[i].close < fob.low
        : candles[i].close > fob.high;
      if (closedBackThrough) {
        invalidatedAfterConfirmation = true;
        break;
      }
    }
    if (invalidatedAfterConfirmation) continue;

    const breakerHigh = fob.high;
    const breakerLow = fob.low;
    const breaker: BreakerBlock = {
      id: `BRK_${fob.id}`,
      direction,
      high: breakerHigh,
      low: breakerLow,
      midpoint: (breakerHigh + breakerLow) / 2,
      originOB: fob,
      flippedAtTs: candles[flippedAtIndex].ts,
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

  return { breakers, ifvgs, unicorns };
}
