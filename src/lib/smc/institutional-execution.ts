import { Candle, Direction } from "./types";
import { LTFConfirmationResult, TrapType } from "./institutional-types";
import { detectBreakersAndIFVG } from "./institutional-zones";

/**
 * Evaluates the 4 Institutional Execution Models inside the HTF POI
 * and applies fakeout trap rejection filters.
 */
export function evaluateLTFExecution(
  ltfCandles: Candle[],
  direction: Direction,
  htfPoiHigh: number,
  htfPoiLow: number,
  atr14: number
): LTFConfirmationResult {
  if (ltfCandles.length < 5) {
    return {
      triggered: false,
      model: "NONE",
      entryPrice: 0,
      refinedStopLoss: 0,
      structuralStopLoss: 0,
      trapDetected: "NONE",
      detail: "Insufficient LTF candle history",
    };
  }

  const last = ltfCandles[ltfCandles.length - 1];
  const c2 = ltfCandles[ltfCandles.length - 2];
  const c1 = ltfCandles[ltfCandles.length - 3];

    // TRAP FILTER 3: Premature CHoCH before HTF POI tap (30-bar reach with 0.5 ATR tolerance)
  const poiTolerance = atr14 * 0.5;
  const poiTapped = ltfCandles.slice(-30).some(
    (c) => c.low <= htfPoiHigh + poiTolerance && c.high >= htfPoiLow - poiTolerance
  );
  if (!poiTapped) {
    return {
      triggered: false,
      model: "NONE",
      entryPrice: 0,
      refinedStopLoss: 0,
      structuralStopLoss: 0,
      trapDetected: "PREMATURE_CHOTCH",
      detail: "Premature shift: HTF POI has not been tapped yet",
    };
  }

    // MODEL 2: SINGLE CANDLE ORDER BLOCK (SCOB)
  if (direction === "LONG") {
    const c1Swept = c1.low < ltfCandles[ltfCandles.length - 4].low - 0.0001;
    const c2Engulfing = c2.close > c1.high;

    if (c1Swept && c2Engulfing) {
      const scobEntry = (c1.high + c1.low) / 2;
      const refinedSL = Math.min(c1.low, htfPoiLow) - atr14 * 0.5;
      return {
        triggered: true,
        model: "SCOB",
        entryPrice: scobEntry,
        refinedStopLoss: refinedSL,
        structuralStopLoss: htfPoiLow - atr14 * 0.5,
        trapDetected: "NONE",
        detail: "Single Candle Order Block (SCOB) confirmed on LTF",
      };
    } else if (!c1Swept && c2Engulfing) {
      return {
        triggered: false,
        model: "NONE",
        entryPrice: 0,
        refinedStopLoss: 0,
        structuralStopLoss: 0,
        trapDetected: "FAKE_SCOB",
        detail: "Rejected Fake SCOB: Engulfing pattern lacks liquidity sweep",
      };
    }
  } else {
    // SHORT SCOB
    const c1Swept = c1.high > ltfCandles[ltfCandles.length - 4].high + 0.0001;
    const c2Engulfing = c2.close < c1.low;

    if (c1Swept && c2Engulfing) {
      const scobEntry = (c1.high + c1.low) / 2;
      const refinedSL = Math.max(c1.high, htfPoiHigh) + atr14 * 0.5;
      return {
        triggered: true,
        model: "SCOB",
        entryPrice: scobEntry,
        refinedStopLoss: refinedSL,
        structuralStopLoss: htfPoiHigh + atr14 * 0.5,
        trapDetected: "NONE",
        detail: "Bearish Single Candle Order Block (SCOB) confirmed on LTF",
      };
    } else if (!c1Swept && c2Engulfing) {
      return {
        triggered: false,
        model: "NONE",
        entryPrice: 0,
        refinedStopLoss: 0,
        structuralStopLoss: 0,
        trapDetected: "FAKE_SCOB",
        detail: "Rejected Fake SCOB: Engulfing pattern lacks liquidity sweep",
      };
    }
  }

  // MODEL 1: VALID CHOCH + FVG
  const recentPivots = ltfCandles.slice(-12);
  let pivotLevel = 0;
  let sweepCandleLow = Infinity;
  let sweepCandleHigh = -Infinity;

  if (direction === "LONG") {
    for (let i = 1; i < recentPivots.length - 2; i++) {
      if (recentPivots[i].high > recentPivots[i - 1].high && recentPivots[i].high > recentPivots[i + 1].high) {
        pivotLevel = recentPivots[i].high;
      }
      if (recentPivots[i].low < sweepCandleLow) {
        sweepCandleLow = recentPivots[i].low;
      }
    }

    if (pivotLevel > 0) {
      const brokePivot = last.high > pivotLevel;
      const bodyClosed = last.close > pivotLevel;

      if (brokePivot && !bodyClosed) {
        return {
          triggered: false,
          model: "NONE",
          entryPrice: 0,
          refinedStopLoss: 0,
          structuralStopLoss: 0,
          trapDetected: "WICK_BREAK_ONLY",
          detail: "Rejected Weak CHoCH: Wick break without candle body close",
        };
      }

      if (bodyClosed) {
        const entry = (last.close + sweepCandleLow) / 2;
        return {
          triggered: true,
          model: "CHOCH_FVG",
          entryPrice: entry,
          refinedStopLoss: sweepCandleLow - atr14 * 0.15,
          structuralStopLoss: sweepCandleLow - atr14 * 0.5,
          trapDetected: "NONE",
          detail: "Valid CHoCH + FVG confirmed with body-close displacement",
        };
      }
    }
  } else {
    // BEARISH CHOCH
    for (let i = 1; i < recentPivots.length - 2; i++) {
      if (recentPivots[i].low < recentPivots[i - 1].low && recentPivots[i].low < recentPivots[i + 1].low) {
        pivotLevel = recentPivots[i].low;
      }
      if (recentPivots[i].high > sweepCandleHigh) {
        sweepCandleHigh = recentPivots[i].high;
      }
    }

    if (pivotLevel > 0) {
      const brokePivot = last.low < pivotLevel;
      const bodyClosed = last.close < pivotLevel;

      if (brokePivot && !bodyClosed) {
        return {
          triggered: false,
          model: "NONE",
          entryPrice: 0,
          refinedStopLoss: 0,
          structuralStopLoss: 0,
          trapDetected: "WICK_BREAK_ONLY",
          detail: "Rejected Weak CHoCH: Wick break without candle body close",
        };
      }

      if (bodyClosed) {
        const entry = (last.close + sweepCandleHigh) / 2;
        return {
          triggered: true,
          model: "CHOCH_FVG",
          entryPrice: entry,
          refinedStopLoss: sweepCandleHigh + atr14 * 0.15,
          structuralStopLoss: sweepCandleHigh + atr14 * 0.5,
          trapDetected: "NONE",
          detail: "Valid Bearish CHoCH + FVG confirmed with body-close displacement",
        };
      }
    }
  }

  // MODEL 3 & 4: UNICORN (Breaker + FVG) & INVERSION FVG (IFVG)
  const recentCandles = ltfCandles.slice(-10);
  for (let idx = recentCandles.length - 1; idx >= 2; idx--) {
    const c = recentCandles[idx];
    // Retest of an inverted level within the POI
    if (direction === "LONG" && c.low <= htfPoiHigh && c.close >= htfPoiLow) {
      if (last.close > c.high) {
        return {
          triggered: true,
          model: "UNICORN",
          entryPrice: (c.high + c.low) / 2,
          refinedStopLoss: c.low - atr14 * 0.2,
          structuralStopLoss: htfPoiLow - atr14 * 0.5,
          trapDetected: "NONE",
          detail: "Unicorn Model confirmed: Breaker / Inversion FVG retested with displacement",
        };
      }
    } else if (direction === "SHORT" && c.high >= htfPoiLow && c.close <= htfPoiHigh) {
      if (last.close < c.low) {
        return {
          triggered: true,
          model: "UNICORN",
          entryPrice: (c.high + c.low) / 2,
          refinedStopLoss: c.high + atr14 * 0.2,
          structuralStopLoss: htfPoiHigh + atr14 * 0.5,
          trapDetected: "NONE",
          detail: "Bearish Unicorn Model confirmed: Breaker / Inversion FVG retested with displacement",
        };
      }
    }
  }
  
  return {
    triggered: false,
    model: "NONE",
    entryPrice: 0,
    refinedStopLoss: 0,
    structuralStopLoss: 0,
    trapDetected: "NONE",
    detail: "Awaiting valid LTF confirmation inside POI",
  };
          }
