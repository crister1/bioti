/**
 * Diagrams 9-12 — LTF confirmation validation (the four "fakeout traps").
 *
 *  1. CHoCH without a liquidity sweep        → inducement trap
 *  2. Weak-displacement CHoCH (no real body) → retail entry trap
 *  3. Premature CHoCH before the HTF POI tap → early-shift trap
 *  4. Fake SCOB (no liquidity grab)          → mid-range engulfing trap
 *
 * Reads CLOSED candles only.
 */
import type { Candle, Direction } from "./types";
import { findSwings } from "./liquidity";
import { idmSwept, pipSize } from "./institutional";

export interface PoiBand { high: number; low: number }
export interface LtfSweep { index: number; level: number; extreme: number }

export type TrapKey = "CHOCH_NO_SWEEP" | "WEAK_DISPLACEMENT" | "PREMATURE_CHOCH" | "FAKE_SCOB";

export interface TrapContext {
  direction: Direction;
  trigger: "CHOCH" | "SCOB";
  poi: PoiBand;
  atr14: number;
  /** Candle index of the CHoCH body close (trigger === "CHOCH"). */
  chochIndex?: number;
  /** Timestamp of SCOB candle 1 (trigger === "SCOB"). */
  scobCandle1Ts?: number;
  /** Bars looked back for the POI interaction (same 30-bar window the pipeline uses). */
  windowBars?: number;
  minBodyAtr?: number;
  minBodyRatio?: number;
}

export interface TrapReport {
  sweep: LtfSweep | null;
  firstTouch: number;
  shiftIndex: number;
  checks: {
    sweepBeforeShift: boolean;
    bodyDisplacement: boolean;
    afterTap: boolean;
    scobLiquidityGrab: boolean;
    fvgPresent: boolean;
  };
  failures: { trap: TrapKey; message: string }[];
}

export function touchIndices(candles: Candle[], poi: PoiBand, tol: number, from: number): number[] {
  const out: number[] = [];
  const lo = poi.low - tol;
  const hi = poi.high + tol;
  for (let i = Math.max(0, from); i < candles.length; i++) {
    if (candles[i].high >= lo && candles[i].low <= hi) out.push(i);
  }
  return out;
}

/**
 * Latest wick-only raid of a CONFIRMED swing pivot (≥0.1 pip beyond it, body closed back inside)
 * that happens AT the POI, inside [fromIdx, beforeIdx).
 */
export function findLtfSweep(
  c: Candle[],
  direction: Direction,
  poi: PoiBand,
  tol: number,
  fromIdx: number,
  beforeIdx: number,
  lookback = 40,
): LtfSweep | null {
  if (c.length < 8) return null;
  const { highs, lows } = findSwings(c);
  const pivots = direction === "LONG" ? lows : highs;
  const pip = pipSize(c[c.length - 1].close);
  let best: LtfSweep | null = null;
  for (let k = Math.max(fromIdx, 3); k < Math.min(beforeIdx, c.length); k++) {
    const cand = c[k];
    const nearPoi = direction === "LONG" ? cand.low <= poi.high + tol : cand.high >= poi.low - tol;
    if (!nearPoi) continue;
    for (const p of pivots) {
      if (p + 2 > k || p < k - lookback) continue; // pivot must already be confirmed at k
      const level = direction === "LONG" ? c[p].low : c[p].high;
      const wick = direction === "LONG" ? cand.low : cand.high;
      const closedBack = direction === "LONG" ? cand.close >= level : cand.close <= level;
      if (closedBack && idmSwept(level, wick, direction, pip)) {
        best = { index: k, level, extreme: wick };
        break;
      }
    }
  }
  return best;
}

function fvgNear(c: Candle[], shiftIdx: number, direction: Direction): boolean {
  for (let i = Math.max(2, shiftIdx); i <= Math.min(c.length - 1, shiftIdx + 2); i++) {
    const a = c[i - 2];
    const b = c[i];
    if (direction === "LONG" ? b.low > a.high : b.high < a.low) return true;
  }
  return false;
}

export function evaluateLtfTraps(c: Candle[], ctx: TrapContext): TrapReport {
  const n = c.length;
  const from = Math.max(0, n - (ctx.windowBars ?? 30));
  const tol = ctx.atr14 * 0.5;
  const touches = touchIndices(c, ctx.poi, tol, from);
  const firstTouch = touches.length ? touches[0] : -1;
  const failures: TrapReport["failures"] = [];
  const checks = { sweepBeforeShift: true, bodyDisplacement: true, afterTap: true, scobLiquidityGrab: true, fvgPresent: false };
  let sweep: LtfSweep | null = null;
  let shiftIndex = -1;

  if (ctx.trigger === "CHOCH") {
    shiftIndex = ctx.chochIndex ?? -1;
    if (shiftIndex < 0 || shiftIndex >= n) {
      return { sweep, firstTouch, shiftIndex, checks, failures };
    }
    checks.afterTap = firstTouch >= 0 && shiftIndex >= firstTouch;
    sweep = findLtfSweep(c, ctx.direction, ctx.poi, tol, from, shiftIndex);
    checks.sweepBeforeShift = sweep != null;
    const k = c[shiftIndex];
    const body = Math.abs(k.close - k.open);
    const range = k.high - k.low;
    const minBodyAtr = ctx.minBodyAtr ?? 0.8;
    const minRatio = ctx.minBodyRatio ?? 0.55;
    checks.bodyDisplacement = range > 0 && body / range >= minRatio && (ctx.atr14 > 0 ? body >= minBodyAtr * ctx.atr14 : true);
    checks.fvgPresent = fvgNear(c, shiftIndex, ctx.direction);

    if (!checks.sweepBeforeShift) failures.push({ trap: "CHOCH_NO_SWEEP", message: "CHoCH printed with no liquidity sweep at the POI (inducement trap)" });
    if (!checks.bodyDisplacement) failures.push({ trap: "WEAK_DISPLACEMENT", message: "CHoCH body is not a displacement candle (wick-heavy / no momentum)" });
    if (!checks.afterTap) failures.push({ trap: "PREMATURE_CHOCH", message: "CHoCH printed before the HTF POI was tapped (early shift)" });
  } else {
    let idx1 = -1;
    for (let i = n - 1; i >= 0; i--) if (c[i].ts === ctx.scobCandle1Ts) { idx1 = i; break; }
    if (idx1 < 0 || idx1 + 2 > n - 1) {
      return { sweep, firstTouch, shiftIndex, checks, failures };
    }
    shiftIndex = idx1 + 2;
    sweep = findLtfSweep(c, ctx.direction, ctx.poi, tol, idx1, idx1 + 2);
    checks.scobLiquidityGrab = sweep != null;
    checks.afterTap = firstTouch >= 0 && idx1 + 1 >= firstTouch;
    if (!checks.scobLiquidityGrab) failures.push({ trap: "FAKE_SCOB", message: "SCOB sweep candle grabbed no swing liquidity at the POI (mid-range engulfing)" });
    if (!checks.afterTap) failures.push({ trap: "PREMATURE_CHOCH", message: "SCOB formed before the HTF POI was tapped" });
  }
  return { sweep, firstTouch, shiftIndex, checks, failures };
}
