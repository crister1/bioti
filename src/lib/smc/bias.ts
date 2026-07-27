import type { Candle, Direction, Mode } from "./types";
import { findSwings } from "./liquidity";
import { detectCHoCH } from "./choch";

export interface BiasResult {
  /** The tradable direction after counter-trend resolution. */
  direction: Direction;
  /** Raw HTF directional bias (never flipped). */
  htfBias: Direction;
  htfReason: string;
  counterTrendAllowed: boolean;
  counterTrendReason: string;
}

/** Pure structural read: HH+HL = bullish, LH+LL = bearish, else range equilibrium. */
export function structuralBias(candles: Candle[]): { dir: Direction; reason: string } {
  if (candles.length < 10) return { dir: "LONG", reason: "insufficient HTF data" };
  const { highs, lows } = findSwings(candles);
  const hs = highs.slice(-2).map((i) => candles[i].high);
  const ls = lows.slice(-2).map((i) => candles[i].low);
  if (hs.length === 2 && ls.length === 2) {
    if (hs[1] > hs[0] && ls[1] > ls[0]) return { dir: "LONG", reason: "Bullish HTF — higher high + higher low" };
    if (hs[1] < hs[0] && ls[1] < ls[0]) return { dir: "SHORT", reason: "Bearish HTF — lower high + lower low" };
  }
  const hi = Math.max(...candles.map((c) => c.high));
  const lo = Math.min(...candles.map((c) => c.low));
  const last = candles[candles.length - 1].close;
  return last >= (hi + lo) / 2
    ? { dir: "LONG", reason: "Bullish HTF — price holding above range equilibrium" }
    : { dir: "SHORT", reason: "Bearish HTF — price pinned below range equilibrium" };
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
export function resolveBias(htfCandles: Candle[], mtfCandles: Candle[], mode: Mode): BiasResult {
  const { dir: htfBias, reason: htfReason } = structuralBias(htfCandles);
  const counterDir: Direction = htfBias === "LONG" ? "SHORT" : "LONG";
  const sweptSide = htfBias === "LONG" ? "HIGH" : "LOW";

  let counterTrendAllowed = false;
  let counterTrendReason = "";
  if (mtfCandles.length >= 20 && majorHtfSweep(htfCandles, sweptSide)) {
    const mtfChoch = detectCHoCH(mtfCandles, counterDir, mode);
    if (mtfChoch.valid) {
      counterTrendAllowed = true;
      counterTrendReason = `HTF swept a major ${sweptSide.toLowerCase()} and the MTF confirmed a ${counterDir === "SHORT" ? "bearish" : "bullish"} CHoCH — ${counterDir} execution unlocked.`;
    }
  }

  return {
    direction: counterTrendAllowed ? counterDir : htfBias,
    htfBias,
    htfReason,
    counterTrendAllowed,
    counterTrendReason,
  };
}