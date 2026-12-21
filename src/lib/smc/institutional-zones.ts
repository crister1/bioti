import { Candle, Direction } from "./types";
import { InstitutionalOB, BreakerBlock, InversionFVG, UnicornZone } from "./institutional-types";

const MIN_SWEEP_PIPS = 0.0001; // ≥0.1 pip buffer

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
 * Validates Order Blocks per institutional anatomy:
 * 1. Preceding Liquidity Sweep (≥ 0.1 pip)
 * 2. Unmitigated 3-Candle FVG (Displacement Imbalance)
 * 3. Body-Close BOS
 * 4. Single-Tap Exhaustion Rule (1st tap valid, 2nd tap spent)
 */
export function detectInstitutionalOBs(candles: Candle[], direction: Direction): InstitutionalOB[] {
  const obs: InstitutionalOB[] = [];
  if (candles.length < 5) return obs;

  for (let i = 2; i < candles.length - 2; i++) {
    const obCandle = candles[i];
    const prevCandle = candles[i - 1];

    if (direction === "LONG") {
      // A bullish OB must be the final bearish candle before bullish displacement.
      // Reject bullish candles and dojis: neither is the opposing candle required by the model.
      if (obCandle.close >= obCandle.open) continue;

      // 1. SSL Sweep Check: OB candle wicks below previous swing low by ≥0.1 pip
      const swept = obCandle.low < prevCandle.low - MIN_SWEEP_PIPS;
      if (!swept) continue;

      // 2. FVG Imbalance: 3-candle displacement [i, i+1, i+2]
      const candleAfter = candles[i + 2];
      const hasFVG = candleAfter.low > obCandle.high;
      if (!hasFVG) continue;

      // 3. Body Close BOS: Next candles must body-close above prior swing
      let hasBodyBOS = false;
      let bosIdx = -1;
      for (let k = i + 1; k < Math.min(i + 8, candles.length); k++) {
        if (candles[k].close > prevCandle.high) {
          hasBodyBOS = true;
          bosIdx = k;
          break;
        }
      }
      if (!hasBodyBOS) continue;

      // 4. Tap and Mitigation Tracking
      const obHigh = obCandle.high;
      const obLow = obCandle.low;
      const lifecycle = assessObLifecycle(candles, bosIdx + 1, "LONG", obHigh, obLow, (obCandle.open + obCandle.close) / 2);
      const { tapCount, isMitigated } = lifecycle;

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
        tapCount,
        isMitigated,
        isSpent: lifecycle.isSpent,
        isValid: !lifecycle.isSpent,
      });
    } else {
      // A bearish OB must be the final bullish candle before bearish displacement.
      // Reject bearish candles and dojis: neither is the opposing candle required by the model.
      if (obCandle.close <= obCandle.open) continue;

      // BEARISH ORDER BLOCK ANATOMY
      const swept = obCandle.high > prevCandle.high + MIN_SWEEP_PIPS;
      if (!swept) continue;

      const candleAfter = candles[i + 2];
      const hasFVG = candleAfter.high < obCandle.low;
      if (!hasFVG) continue;

      let hasBodyBOS = false;
      let bosIdx = -1;
      for (let k = i + 1; k < Math.min(i + 8, candles.length); k++) {
        if (candles[k].close < prevCandle.low) {
          hasBodyBOS = true;
          bosIdx = k;
          break;
        }
      }
      if (!hasBodyBOS) continue;

      const obHigh = obCandle.high;
      const obLow = obCandle.low;
      const lifecycle = assessObLifecycle(candles, bosIdx + 1, "SHORT", obHigh, obLow, (obCandle.open + obCandle.close) / 2);
      const { tapCount, isMitigated } = lifecycle;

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
        tapCount,
        isMitigated,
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
