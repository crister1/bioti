import type { BiasDirection, Candle, Direction, Mode, Timeframe } from "./types";
import { detectCHoCH } from "./choch";
import { validateExternalProtectedLevels } from "./external-liquidity";
import type { StructuralLevel } from "./institutional-structure";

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

  // Direction is established by a protected external swing: a real liquidity
  // raid, reclaim, and confirmed body-close BOS. A lone close through an old
  // internal pivot is not enough to reverse the matrix mandate.
  const levels = validateExternalProtectedLevels(candles);
  const candidates: Array<{ dir: Direction; level: StructuralLevel }> = [];
  if (levels.protectedLow) candidates.push({ dir: "LONG", level: levels.protectedLow });
  if (levels.protectedHigh) candidates.push({ dir: "SHORT", level: levels.protectedHigh });
  candidates.sort((a, b) => (a.level.bosTs ?? a.level.ts) - (b.level.bosTs ?? b.level.ts));

  const latest = candidates.at(-1);
  if (!latest) return { dir: "RANGING", reason: `${tag}ranging — no confirmed swept-and-protected external swing` };
  const level = latest.level;
  const directionLabel = latest.dir === "LONG" ? "bullish protected low" : "bearish protected high";
  return {
    dir: latest.dir,
    reason: `${directionLabel} @ ${fmtPrice(level.price)} confirmed by liquidity raid, reclaim and body-close BOS`,
    ts: level.bosTs ?? level.ts,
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