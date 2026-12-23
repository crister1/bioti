import type { Candle, CHoCHResult, Direction, Mode } from "./types";
import { findSwings } from "./liquidity";
import { structurePointDepth } from "./structure-depth";

/** A CHoCH break requires a directional candle body to close beyond the protected flip level. */
function bodyBreaks(c: Candle, level: number, dir: Direction): boolean {
  return dir === "SHORT"
    ? c.close < c.open && c.close < level
    : c.close > c.open && c.close > level;
}

/**
 * Structural CHoCH, independent of mode:
 * LONG: confirmed bearish BOS/LL -> post-LL retracement LH -> bullish body close above LH.
 * SHORT: confirmed bullish BOS/HH -> post-HH retracement HL -> bearish body close below HL.
 * A wick-only break never confirms. The pullback level must be formed AFTER the LL/HH.
 */
function chochStructural(candles: Candle[], direction: Direction): CHoCHResult {
  const { highs, lows } = findSwings(candles);

  if (direction === "LONG") {
    let lowerLow: { swing: number; at: number } | null = null;
    for (const swing of lows) {
      const level = candles[swing].low;
      for (let i = swing + 1; i < candles.length; i++) {
        if (bodyBreaks(candles[i], level, "SHORT")) {
          if (!lowerLow || i > lowerLow.at) lowerLow = { swing, at: i };
          break;
        }
      }
    }
    if (!lowerLow) return { valid: false, validationType: "NONE", message: "No confirmed Lower Low — waiting for bearish body close below a prior swing low" };

    // The LH must form after the LL. Exclude both the LL candle and the candidate break candle.
    for (let i = lowerLow.at + 2; i < candles.length; i++) {
      let lh = -Infinity;
      let lhIdx = -1;
      for (let j = lowerLow.at + 1; j < i; j++) {
        if (candles[j].high > lh) { lh = candles[j].high; lhIdx = j; }
      }
      if (lhIdx < 0) continue;
      const depth = structurePointDepth(candles, lhIdx, "LH");
      if (!depth.isValidForChoch) continue;
      if (bodyBreaks(candles[i], lh, "LONG")) {
        return {
          valid: true, validationType: "BODY_CHOCH_STRICT", preRaidLevel: lh,
          message: "Bullish CHoCH — Lower Low formed, post-LL Lower High broken by bullish body close",
          index: i, ts: candles[i].ts, direction,
        };
      }
    }
    const pullback = candles.slice(lowerLow.at + 1);
    const lh = pullback.reduce((best, c) => Math.max(best, c.high), -Infinity);
    return {
      valid: false, validationType: "NONE",
      ...(Number.isFinite(lh) ? { preRaidLevel: lh } : {}),
      message: "Lower Low confirmed — waiting for a post-LL Lower High and bullish body close above it",
    };
  }

  let higherHigh: { swing: number; at: number } | null = null;
  for (const swing of highs) {
    const level = candles[swing].high;
    for (let i = swing + 1; i < candles.length; i++) {
      if (bodyBreaks(candles[i], level, "LONG")) {
        if (!higherHigh || i > higherHigh.at) higherHigh = { swing, at: i };
        break;
      }
    }
  }
  if (!higherHigh) return { valid: false, validationType: "NONE", message: "No confirmed Higher High — waiting for bullish body close above a prior swing high" };

  // The HL must form after the HH. Exclude both the HH candle and the candidate break candle.
  for (let i = higherHigh.at + 2; i < candles.length; i++) {
    let hl = Infinity;
    let hlIdx = -1;
    for (let j = higherHigh.at + 1; j < i; j++) {
      if (candles[j].low < hl) { hl = candles[j].low; hlIdx = j; }
    }
    if (hlIdx < 0) continue;
    const depth = structurePointDepth(candles, hlIdx, "HL");
    if (!depth.isValidForChoch) continue;
    if (bodyBreaks(candles[i], hl, "SHORT")) {
      return {
        valid: true, validationType: "BODY_CHOCH_STRICT", preRaidLevel: hl,
        message: "Bearish CHoCH — Higher High formed, post-HH Higher Low broken by bearish body close",
        index: i, ts: candles[i].ts, direction,
      };
    }
  }
  const pullback = candles.slice(higherHigh.at + 1);
  const hl = pullback.reduce((best, c) => Math.min(best, c.low), Infinity);
  return {
    valid: false, validationType: "NONE",
    ...(Number.isFinite(hl) ? { preRaidLevel: hl } : {}),
    message: "Higher High confirmed — waiting for a post-HH Higher Low and bearish body close below it",
  };
}


export interface PoiChochContext {
  poiHigh: number;
  poiLow: number;
  afterTs: number;
}

/** Two-stage POI CHoCH: sweep Candle A by body close, then body-close through the reaction candle. */
function poiAnchoredChoch(candles: Candle[], direction: Direction, context: PoiChochContext): CHoCHResult {
  const taps = candles.map((c, i) => ({ c, i }))
    .filter(({ c }) => c.ts > context.afterTs && c.high >= context.poiLow && c.low <= context.poiHigh)
    .map(({ i }) => i);
  if (!taps.length) return { valid: false, validationType: "NONE", message: "Waiting for the post-inducement POI tap (Candle A)" };

  // Candle A is the deepest bullish POI tap or highest bearish POI tap in this setup lifecycle.
  const aIndex = taps.reduce((best, i) => direction === "LONG"
    ? (candles[i].low < candles[best].low ? i : best)
    : (candles[i].high > candles[best].high ? i : best), taps[0]);
  const a = candles[aIndex];

  for (let sweepIdx = aIndex + 3; sweepIdx < candles.length; sweepIdx++) {
    const sweptA = direction === "LONG" ? candles[sweepIdx].close < a.low : candles[sweepIdx].close > a.high;
    if (!sweptA) continue;

    // Select the latest valid reaction pivot formed after A and before the close through A.
    let reactionIdx = -1;
    for (let j = aIndex + 2; j < sweepIdx; j++) {
      const pivot = direction === "LONG"
        ? candles[j].low > a.low && candles[j].low < candles[j - 1].low && candles[j].low <= candles[j + 1].low
        : candles[j].high < a.high && candles[j].high > candles[j - 1].high && candles[j].high >= candles[j + 1].high;
      if (pivot) reactionIdx = j;
    }
    if (reactionIdx < 0) continue;
    const reactionLevel = direction === "LONG" ? candles[reactionIdx].high : candles[reactionIdx].low;

    // Confirmation must occur after the candle-body close beyond Candle A.
    for (let confirmIdx = sweepIdx + 1; confirmIdx < candles.length; confirmIdx++) {
      const confirmed = direction === "LONG"
        ? candles[confirmIdx].close > reactionLevel && candles[confirmIdx].close > candles[confirmIdx].open
        : candles[confirmIdx].close < reactionLevel && candles[confirmIdx].close < candles[confirmIdx].open;
      if (!confirmed) continue;
      return {
        valid: true, validationType: "BODY_CHOCH_STRICT", preRaidLevel: reactionLevel,
        sweepPrice: direction === "LONG" ? candles[sweepIdx].low : candles[sweepIdx].high,
        message: direction === "LONG"
          ? "Bullish POI CHoCH: Candle A body-closed below, then bullish body closed above the HL candle high"
          : "Bearish POI CHoCH: Candle A body-closed above, then bearish body closed below the LH candle low",
        index: confirmIdx, ts: candles[confirmIdx].ts, direction,
      };
    }
  }

  return {
    valid: false, validationType: "NONE",
    preRaidLevel: direction === "LONG" ? a.low : a.high,
    message: direction === "LONG"
      ? "Candle A identified — waiting for a Higher Low, body close below A, then body close above the HL candle high"
      : "Candle A identified — waiting for a Lower High, body close above A, then body close below the LH candle low",
  };
}

export function detectCHoCH(candles: Candle[], direction: Direction, _mode: Mode, poiContext?: PoiChochContext): CHoCHResult {
  if (candles.length < 20) return { valid: false, validationType: "NONE", message: "Insufficient candles" };
  return poiContext ? poiAnchoredChoch(candles, direction, poiContext) : chochStructural(candles, direction);
}

/** Most recent CHoCH of either direction, used to reject a superseded directional break. */
export function detectLatestCHoCH(candles: Candle[], mode: Mode, poiContext?: PoiChochContext): CHoCHResult {
  const long = detectCHoCH(candles, "LONG", mode, poiContext);
  const short = detectCHoCH(candles, "SHORT", mode, poiContext);
  if (long.valid && short.valid) return (long.index ?? -1) >= (short.index ?? -1) ? long : short;
  if (long.valid) return long;
  if (short.valid) return short;
  return { valid: false, validationType: "NONE", message: "No CHoCH in either direction" };
}
