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
        // Enforce FVG in the displacement leg (Diagrams 3 & 4)
        let fvgMid = 0;
        let fvgFound = false;
        const len = ltfCandles.length;
        for (let i = len - 1; i >= len - 3 && i >= 2; i--) {
          const cPrev = ltfCandles[i - 2];
          const cCurr = ltfCandles[i];
          if (cCurr.low > cPrev.high) {
            fvgFound = true;
            fvgMid = (cPrev.high + cCurr.low) / 2;
            break;
          }
        }

        if (!fvgFound) {
          return {
            triggered: false,
            model: "NONE",
            entryPrice: 0,
            refinedStopLoss: 0,
            structuralStopLoss: 0,
            trapDetected: "WICK_BREAK_ONLY",
            detail: "Rejected CHoCH: Displacement lacks Fair Value Gap (FVG)",
          };
        }

        const refinedSL = Math.min(sweepCandleLow, htfPoiLow) - atr14 * 0.5;
        return {
          triggered: true,
          model: "CHOCH_FVG",
          entryPrice: fvgMid,
          refinedStopLoss: refinedSL,
          structuralStopLoss: htfPoiLow - atr14 * 0.5,
          trapDetected: "NONE",
          detail: "Valid CHoCH + FVG confirmed: Entry anchored to FVG 50% Consequent Encroachment",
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
        // Enforce Bearish displacement FVG
        let fvgMid = 0;
        let fvgFound = false;
        const len = ltfCandles.length;
        for (let i = len - 1; i >= len - 3 && i >= 2; i--) {
          const cPrev = ltfCandles[i - 2];
          const cCurr = ltfCandles[i];
          if (cPrev.low > cCurr.high) {
            fvgFound = true;
            fvgMid = (cPrev.low + cCurr.high) / 2;
            break;
          }
        }

        if (!fvgFound) {
          return {
            triggered: false,
            model: "NONE",
            entryPrice: 0,
            refinedStopLoss: 0,
            structuralStopLoss: 0,
            trapDetected: "WICK_BREAK_ONLY",
            detail: "Rejected Bearish CHoCH: Displacement lacks Fair Value Gap (FVG)",
          };
        }

        const refinedSL = Math.max(sweepCandleHigh, htfPoiHigh) + atr14 * 0.5;
        return {
          triggered: true,
          model: "CHOCH_FVG",
          entryPrice: fvgMid,
          refinedStopLoss: refinedSL,
          structuralStopLoss: htfPoiHigh + atr14 * 0.5,
          trapDetected: "NONE",
          detail: "Valid Bearish CHoCH + FVG confirmed: Entry anchored to FVG 50% Consequent Encroachment",
        };
      }
    }
  }

  // MODEL 3 & 4: UNICORN (Breaker + FVG) & INVERSION FVG (IFVG) (Diagrams 7 & 8)
  const { ifvgs, unicorns } = detectBreakersAndIFVG(ltfCandles, direction);

  if (unicorns.length > 0) {
    const uni = unicorns[unicorns.length - 1];
    const tapped = last.low <= uni.high && last.high >= uni.low;
    if (tapped && (direction === "LONG" ? last.close > last.open : last.close < last.open)) {
      return {
        triggered: true,
        model: "UNICORN",
        entryPrice: (uni.high + uni.low) / 2,
        refinedStopLoss: direction === "LONG" ? Math.min(uni.low, htfPoiLow) - atr14 * 0.5 : Math.max(uni.high, htfPoiHigh) + atr14 * 0.5,
        structuralStopLoss: direction === "LONG" ? htfPoiLow - atr14 * 0.5 : htfPoiHigh + atr14 * 0.5,
        trapDetected: "NONE",
        detail: "Unicorn Model confirmed: Breaker + FVG confluence retested with displacement",
      };
    }
  }

  if (ifvgs.length > 0) {
    const ifvg = ifvgs[ifvgs.length - 1];
    const tapped = last.low <= ifvg.high && last.high >= ifvg.low;
    if (tapped && (direction === "LONG" ? last.close > last.open : last.close < last.open)) {
      return {
        triggered: true,
        model: "IFVG",
        entryPrice: ifvg.midpoint,
        refinedStopLoss: direction === "LONG" ? Math.min(ifvg.low, htfPoiLow) - atr14 * 0.5 : Math.max(ifvg.high, htfPoiHigh) + atr14 * 0.5,
        structuralStopLoss: direction === "LONG" ? htfPoiLow - atr14 * 0.5 : htfPoiHigh + atr14 * 0.5,
        trapDetected: "NONE",
        detail: "Inversion FVG (IFVG) confirmed: Inverted gap retested with displacement",
      };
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
