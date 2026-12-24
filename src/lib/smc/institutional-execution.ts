import { Candle, Direction } from "./types";
import { LTFConfirmationResult } from "./institutional-types";
import { findSwings } from "./liquidity";

/**
 * LTF execution confirmation using closed OHLC candles only.
 * A valid trigger is either a directional body-close CHoCH through a confirmed
 * swing level, or a directional engulfing candle after the POI has been tapped.
 * SCOB is deliberately not an execution requirement.
 */
export function evaluateLTFExecution(
  ltfCandles: Candle[],
  direction: Direction,
  htfPoiHigh: number,
  htfPoiLow: number,
  atr14: number,
  chochLevel?: number,
): LTFConfirmationResult {
  if (ltfCandles.length < 5) {
    return {
      triggered: false, model: "NONE", entryPrice: 0, refinedStopLoss: 0,
      structuralStopLoss: 0, trapDetected: "NONE", detail: "Insufficient closed LTF candle history",
    };
  }

  const last = ltfCandles[ltfCandles.length - 1];
  const previous = ltfCandles[ltfCandles.length - 2];
  const poiTapped = ltfCandles.some((c) =>
    c.low <= htfPoiHigh && c.high >= htfPoiLow);
  if (!poiTapped) {
    return {
      triggered: false, model: "NONE", entryPrice: 0, refinedStopLoss: 0,
      structuralStopLoss: 0, trapDetected: "PREMATURE_CHOTCH",
      detail: "Waiting for price to tap the unmitigated POI before LTF confirmation",
    };
  }

  // Only pivots confirmed before the current trigger candle may be broken.
  const priorCandles = ltfCandles.slice(0, -1);
  const swings = findSwings(priorCandles);
  const inferredLevel = direction === "LONG"
    ? (swings.highs.length ? priorCandles[swings.highs[swings.highs.length - 1]].high : undefined)
    : (swings.lows.length ? priorCandles[swings.lows[swings.lows.length - 1]].low : undefined);
  const level = chochLevel ?? inferredLevel;
  const bodyChoch = level != null && Number.isFinite(level) && (
    direction === "LONG"
      ? last.close > last.open && last.close > level
      : last.close < last.open && last.close < level
  );

  const engulfing = direction === "LONG"
    ? last.close > last.open && previous.close < previous.open &&
      last.open <= previous.close && last.close >= previous.open
    : last.close < last.open && previous.close > previous.open &&
      last.open >= previous.close && last.close <= previous.open;

  if (!bodyChoch && !engulfing) {
    const wickOnly = level != null && (
      direction === "LONG" ? last.high > level && last.close <= level
        : last.low < level && last.close >= level
    );
    return {
      triggered: false, model: "NONE", entryPrice: 0, refinedStopLoss: 0,
      structuralStopLoss: 0, trapDetected: wickOnly ? "WICK_BREAK_ONLY" : "NONE",
      detail: wickOnly
        ? "Rejected wick-only break; a candle body close is required"
        : "Waiting for a directional LTF CHoCH body close or engulfing candle",
    };
  }

  const reactionExtreme = direction === "LONG"
    ? Math.min(last.low, previous.low)
    : Math.max(last.high, previous.high);
  return {
    triggered: true,
    model: bodyChoch ? "CHOCH_BODY" : "ENGULFING",
    entryPrice: last.close,
    refinedStopLoss: reactionExtreme,
    structuralStopLoss: direction === "LONG" ? htfPoiLow : htfPoiHigh,
    trapDetected: "NONE",
    detail: bodyChoch
      ? "LTF CHoCH confirmed by directional candle-body close"
      : "LTF directional engulfing confirmation after POI tap",
  };
}
