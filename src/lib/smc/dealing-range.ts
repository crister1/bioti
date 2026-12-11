/**
 * Diagrams 1-4 & 15 — protected dealing range, premium/discount halves and the 62-79% OTE band.
 *
 * Pure and headless. The range runs from the PROTECTED swing (the low that swept sell-side liquidity
 * and produced the BOS, or the mirror high) to the EXTERNAL swing that is the TP target.
 *
 * Retracement depth is measured the way the diagrams label it:
 *   LONG : 0 % at the external swing HIGH, 100 % at the protected swing LOW  (discount = depth ≥ 50 %)
 *   SHORT: 0 % at the external swing LOW,  100 % at the protected swing HIGH (premium  = depth ≥ 50 %)
 */
import type { Candle, Direction } from "./types";

export const OTE_MIN = 0.618;
export const OTE_MAX = 0.786;
export const OTE_SWEET = 0.705;

export interface ProtectedDealingRange {
  high: number;
  low: number;
  equilibrium: number;
  anchor: "PROTECTED_SWING" | "EXTREME_FALLBACK";
  /** External swing = TP target: BSL for longs, SSL for shorts. */
  externalTarget: number;
}

const mkRange = (
  high: number,
  low: number,
  anchor: ProtectedDealingRange["anchor"],
  direction: Direction,
): ProtectedDealingRange | null =>
  Number.isFinite(high) && Number.isFinite(low) && high > low
    ? { high, low, equilibrium: (high + low) / 2, anchor, externalTarget: direction === "LONG" ? high : low }
    : null;

/**
 * @param protectedPrice validated Protected Low (LONG) / Protected High (SHORT) price from the
 *   engine (`AnalysisResult.protectedLow / protectedHigh`). When absent the range falls back to the
 *   window extremes and is labelled EXTREME_FALLBACK so the UI never presents it as protected.
 */
export function buildProtectedDealingRange(
  candles: Candle[],
  direction: Direction,
  protectedPrice?: number,
  lookback = 200,
): ProtectedDealingRange | null {
  if (candles.length < 12) return null;
  const win = candles.slice(-lookback);

  if (protectedPrice != null && Number.isFinite(protectedPrice)) {
    let idx = -1;
    for (let i = win.length - 1; i >= 0; i--) {
      if ((direction === "LONG" ? win[i].low : win[i].high) === protectedPrice) { idx = i; break; }
    }
    if (idx >= 0) {
      if (direction === "LONG") {
        let hi = -Infinity;
        for (let i = idx; i < win.length; i++) hi = Math.max(hi, win[i].high);
        const r = mkRange(hi, protectedPrice, "PROTECTED_SWING", direction);
        if (r) return r;
      } else {
        let lo = Infinity;
        for (let i = idx; i < win.length; i++) lo = Math.min(lo, win[i].low);
        const r = mkRange(protectedPrice, lo, "PROTECTED_SWING", direction);
        if (r) return r;
      }
    }
  }

  // Fallback: window extreme + the opposite extreme printed after it.
  let hiI = 0;
  let loI = 0;
  for (let i = 1; i < win.length; i++) {
    if (win[i].high > win[hiI].high) hiI = i;
    if (win[i].low < win[loI].low) loI = i;
  }
  if (direction === "LONG") {
    let hi = -Infinity;
    for (let i = loI; i < win.length; i++) hi = Math.max(hi, win[i].high);
    return mkRange(hi, win[loI].low, "EXTREME_FALLBACK", direction);
  }
  let lo = Infinity;
  for (let i = hiI; i < win.length; i++) lo = Math.min(lo, win[i].low);
  return mkRange(win[hiI].high, lo, "EXTREME_FALLBACK", direction);
}

/** 0 = external-swing end of the range, 1 = protected-swing end. NaN for a degenerate range. */
export function retracementDepth(price: number, r: { high: number; low: number }, direction: Direction): number {
  const span = r.high - r.low;
  if (!(span > 0)) return NaN;
  return direction === "LONG" ? (r.high - price) / span : (price - r.low) / span;
}

/** Price at a given retracement depth. */
export function priceAtDepth(depth: number, r: { high: number; low: number }, direction: Direction): number {
  const span = r.high - r.low;
  return direction === "LONG" ? r.high - depth * span : r.low + depth * span;
}

export interface DepthRead {
  depth: number;
  /** On the correct side of equilibrium (discount for LONG, premium for SHORT) and not beyond the protected swing. */
  correctHalf: boolean;
  /** Price has traded beyond the protected swing — the dealing range is broken. */
  beyondProtected: boolean;
  inOte: boolean;
}

export function readDepth(price: number, r: { high: number; low: number }, direction: Direction): DepthRead {
  const depth = retracementDepth(price, r, direction);
  const ok = Number.isFinite(depth);
  return {
    depth,
    correctHalf: ok && depth >= 0.5 && depth <= 1,
    beyondProtected: ok && depth > 1,
    inOte: ok && depth >= OTE_MIN && depth <= OTE_MAX,
  };
}

/** The 62-79 % band expressed as prices (low < high regardless of direction). */
export function oteBand(r: { high: number; low: number }, direction: Direction): { low: number; high: number; sweet: number } {
  const a = priceAtDepth(OTE_MIN, r, direction);
  const b = priceAtDepth(OTE_MAX, r, direction);
  return { low: Math.min(a, b), high: Math.max(a, b), sweet: priceAtDepth(OTE_SWEET, r, direction) };
}
