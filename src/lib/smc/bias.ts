import type { BiasDirection, Candle, Direction, Mode, Timeframe } from "./types";
import { detectCHoCH } from "./choch";
import { validateExternalProtectedLevels } from "./external-liquidity";
import { findSwings } from "./liquidity";
import type { StructuralLevel } from "./institutional";

export interface BiasResult {
  /** The tradable direction after counter-trend resolution. */
  direction: Direction;
  /** False when neither HTF nor MTF has a confirmed directional mandate. */
  directionalMandate: boolean;
  /** Raw HTF directional bias (never flipped). LONG | SHORT | RANGING. */
  htfBias: BiasDirection;
  htfReason: string;
  /** Which timeframe the tradable direction was actually read from. */
  biasTimeframe: Timeframe;
  counterTrendAllowed: boolean;
  counterTrendReason: string;
  /** Timestamp of the BOS candle that established the current directional bias. */
  biasBosTs?: number;
  /** Raw MTF structural read (used for MTF↔HTF alignment and ranging-HTF fallback). */
  mtfBias?: BiasDirection;
}

export interface TrendRead {
  dir: BiasDirection;
  reason: string;
  /** Timestamp of the confirming BOS candle (undefined when RANGING). */
  ts?: number;
  protectedHigh?: number;
  protectedLow?: number;
}

function fmtPrice(p: number): string {
  return p >= 100 ? p.toLocaleString(undefined, { maximumFractionDigits: 2 }) : p.toFixed(4);
}

/**
 * Trend read from real market structure — NOT from range position and NOT from fib.
 *
 * Bullish  = the most recent confirmed break of structure was a BODY CLOSE above a prior swing high.
 * Bearish  = the most recent confirmed break of structure was a BODY CLOSE below a prior swing low.
 * Neither  = RANGING (no directional mandate — the engine waits).
 *
 * A wick through a level never counts; that is a liquidity sweep, handled elsewhere.
 */
export function structuralBias(candles: Candle[], tf?: Timeframe): TrendRead {
  const tag = tf ? `${tf} ` : "";
  if (candles.length < 5) return { dir: "RANGING", reason: `Insufficient ${tag}data for a structural read` };

  const { highs, lows } = findSwings(candles);
  let highCursor = 0;
  let lowCursor = 0;
  let currentSwingHigh: { index: number; price: number } | undefined;
  let currentSwingLow: { index: number; price: number } | undefined;
  let trend: -1 | 0 | 1 = 0;
  let protectedLow: number | undefined;
  let protectedHigh: number | undefined;
  let previousBosIndex = 0;
  let lastEvent: "BOS" | "CHoCH" | undefined;
  let lastEventIndex = -1;

  const extremeBetween = (from: number, to: number, side: "LOW" | "HIGH"): number => {
    let value = side === "LOW" ? Infinity : -Infinity;
    for (let i = Math.max(0, from); i <= to; i++) {
      value = side === "LOW" ? Math.min(value, candles[i].low) : Math.max(value, candles[i].high);
    }
    return value;
  };

  // A swing becomes available only after its two right-hand candles have closed.
  for (let i = 4; i < candles.length; i++) {
    while (highCursor < highs.length && highs[highCursor] + 2 <= i) {
      const index = highs[highCursor++];
      if (index > previousBosIndex) currentSwingHigh = { index, price: candles[index].high };
    }
    while (lowCursor < lows.length && lows[lowCursor] + 2 <= i) {
      const index = lows[lowCursor++];
      if (index > previousBosIndex) currentSwingLow = { index, price: candles[index].low };
    }

    const previousClose = candles[i - 1].close;
    const close = candles[i].close;

    if (trend === 0) {
      const bullishBreak = currentSwingHigh != null &&
        previousClose <= currentSwingHigh.price && close > currentSwingHigh.price;
      const bearishBreak = currentSwingLow != null &&
        previousClose >= currentSwingLow.price && close < currentSwingLow.price;
      if (bullishBreak) {
        trend = 1;
        protectedLow = extremeBetween(0, i, "LOW");
        protectedHigh = undefined;
        previousBosIndex = i;
        currentSwingHigh = undefined;
        lastEvent = "BOS";
        lastEventIndex = i;
      } else if (bearishBreak) {
        trend = -1;
        protectedHigh = extremeBetween(0, i, "HIGH");
        protectedLow = undefined;
        previousBosIndex = i;
        currentSwingLow = undefined;
        lastEvent = "BOS";
        lastEventIndex = i;
      }
      continue;
    }

    if (trend === 1) {
      // CHoCH: a closed candle below the active protected low flips the trend.
      if (protectedLow != null && close < protectedLow) {
        trend = -1;
        protectedHigh = extremeBetween(previousBosIndex, i, "HIGH");
        protectedLow = undefined;
        previousBosIndex = i;
        currentSwingHigh = undefined;
        currentSwingLow = undefined;
        lastEvent = "CHoCH";
        lastEventIndex = i;
        continue;
      }
      // BOS continuation: close above the latest confirmed swing high. Refresh
      // protected_low to the lowest low since the previous BOS.
      if (currentSwingHigh && currentSwingHigh.index > previousBosIndex &&
          previousClose <= currentSwingHigh.price && close > currentSwingHigh.price) {
        protectedLow = extremeBetween(previousBosIndex, i, "LOW");
        previousBosIndex = i;
        currentSwingHigh = undefined;
        lastEvent = "BOS";
        lastEventIndex = i;
      }
      continue;
    }

    // trend === -1
    if (protectedHigh != null && close > protectedHigh) {
      trend = 1;
      protectedLow = extremeBetween(previousBosIndex, i, "LOW");
      protectedHigh = undefined;
      previousBosIndex = i;
      currentSwingHigh = undefined;
      currentSwingLow = undefined;
      lastEvent = "CHoCH";
      lastEventIndex = i;
      continue;
    }
    // Bearish BOS continuation: close below the latest confirmed swing low.
    if (currentSwingLow && currentSwingLow.index > previousBosIndex &&
        previousClose >= currentSwingLow.price && close < currentSwingLow.price) {
      protectedHigh = extremeBetween(previousBosIndex, i, "HIGH");
      previousBosIndex = i;
      currentSwingLow = undefined;
      lastEvent = "BOS";
      lastEventIndex = i;
    }
  }

  if (trend === 0 || lastEventIndex < 0) {
    return { dir: "RANGING", reason: `${tag}ranging — no confirmed body-close BOS` };
  }
  const dir: Direction = trend === 1 ? "LONG" : "SHORT";
  const activeLevel = trend === 1 ? protectedLow : protectedHigh;
  const structureLabel = trend === 1 ? "protected low" : "protected high";
  return {
    dir,
    reason: `${tag}${trend === 1 ? "bullish" : "bearish"} ${lastEvent} — active ${structureLabel} ${activeLevel == null ? "unavailable" : `@${fmtPrice(activeLevel)}`}`,
    ts: candles[lastEventIndex].ts,
    protectedLow,
    protectedHigh,
  };
}

/** Major HTF liquidity raid: wick past the prior extreme, body closes back inside. */
function majorHtfSweep(candles: Candle[], side: "HIGH" | "LOW"): boolean {
  if (candles.length < 12) return false;
  const lookback = 5;
  const recent = candles.slice(-lookback);
  const prior = candles.slice(0, -lookback);
  if (!prior.length) return false;
  const extreme = side === "HIGH" ? Math.max(...prior.map((c) => c.high)) : Math.min(...prior.map((c) => c.low));
  return recent.some((c) =>
    side === "HIGH" ? c.high > extreme && c.close <= extreme : c.low < extreme && c.close >= extreme,
  );
}

/**
 * Resolve the tradable bias.
 * Default: trade WITH the HTF bias only (long-only if HTF bullish, short-only if bearish).
 * Exception (counter-trend unlock, per spec):
 *   HTF bullish + HTF swept a major HIGH + MTF prints a bearish CHoCH => shorts unlocked.
 *   HTF bearish + HTF swept a major LOW  + MTF prints a bullish CHoCH => longs  unlocked.
 */
export function resolveBias(
  htfCandles: Candle[],
  mtfCandles: Candle[],
  mode: Mode,
  tfs?: { mtf: Timeframe; htf: Timeframe },
): BiasResult {
  const htfTf = tfs?.htf;
  const mtfTf = tfs?.mtf;
  const htfRead = structuralBias(htfCandles, htfTf);
  const { dir: htfBias, reason: htfReason } = htfRead;
  const mtfRead = structuralBias(mtfCandles, mtfTf);

  // Counter-trend unlock only makes sense against a directional HTF.
  const counterDir: Direction | null = htfBias === "LONG" ? "SHORT" : htfBias === "SHORT" ? "LONG" : null;
  const sweptSide = htfBias === "LONG" ? "HIGH" : "LOW";

  let counterTrendAllowed = false;
  let counterTrendReason = "";
  if (counterDir && mtfCandles.length >= 20 && majorHtfSweep(htfCandles, sweptSide)) {
    const mtfChoch = detectCHoCH(mtfCandles, counterDir, mode);
    if (mtfChoch.valid) {
      counterTrendAllowed = true;
      counterTrendReason = `HTF (${htfTf ?? "HTF"}) swept a major ${sweptSide.toLowerCase()} and the MTF (${mtfTf ?? "MTF"}) confirmed a ${counterDir === "SHORT" ? "bearish" : "bullish"} CHoCH — bias source switched to the ${mtfTf ?? "MTF"} structure.`;
    }
  }

  // When counter-trend is unlocked the tradable direction is read from the MTF (1H) structure.
  let direction: Direction;
  let directionalMandate = htfBias !== "RANGING" || mtfRead.dir !== "RANGING";
  let biasTimeframe: Timeframe = htfTf ?? "1D";
  let biasBosTs: number | undefined = htfRead.ts;
  if (counterTrendAllowed && counterDir) {
    direction = mtfRead.dir === "RANGING" ? counterDir : (mtfRead.dir as Direction);
    biasTimeframe = mtfTf ?? "1H";
    biasBosTs = mtfRead.ts;
  } else if (htfBias !== "RANGING") {
    direction = htfBias;
  } else {
    // HTF ranging — use confirmed MTF structure only. If both are ranging,
    // retain LONG solely as a type-compatible internal placeholder; the explicit
    // directionalMandate=false blocks qualification and must never be presented
    // as a confirmed bullish bias.
    direction = mtfRead.dir === "RANGING" ? "LONG" : mtfRead.dir;
    biasTimeframe = mtfTf ?? "1H";
    biasBosTs = mtfRead.ts;
  }

  return {
    direction,
    directionalMandate,
    htfBias,
    htfReason,
    biasTimeframe,
    counterTrendAllowed,
    counterTrendReason,
    biasBosTs,
    mtfBias: mtfRead.dir,
  };
}