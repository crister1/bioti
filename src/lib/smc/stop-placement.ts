/**
 * Diagram 16 — institutional stop-loss placement.
 *
 *  ✔ behind the LTF confirmation sweep wick (refined, high-RR) or the protected swing that swept liquidity
 *  ✘ inside the POI / at the OB 50% / mid-FVG (the stop becomes liquidity for a deeper mitigation)
 *  ✘ directly behind UNSWEPT equal lows / highs (the pool is a magnet; the stop is hunted first)
 *
 * The planner is widen-only by default: it can only move an existing stop further from entry,
 * so it never tightens risk the core engine already priced in.
 */
import type { Candle, Direction } from "./types";
import { findSwings } from "./liquidity";

export interface EqualLiquidity { level: number; touches: number; index: number }

export function findEqualLiquidity(candles: Candle[], direction: Direction, tol: number, lookback = 60): EqualLiquidity[] {
  const { highs, lows } = findSwings(candles);
  const from = candles.length - lookback;
  const piv = (direction === "LONG" ? lows : highs).filter((i) => i >= from);
  const pts = piv.map((i) => ({ i, p: direction === "LONG" ? candles[i].low : candles[i].high }));
  const out: EqualLiquidity[] = [];
  for (let a = 0; a < pts.length; a++) {
    const group = [pts[a]];
    for (let b = a + 1; b < pts.length; b++) if (Math.abs(pts[b].p - pts[a].p) <= tol) group.push(pts[b]);
    if (group.length < 2) continue;
    const level = direction === "LONG" ? Math.min(...group.map((g) => g.p)) : Math.max(...group.map((g) => g.p));
    const last = Math.max(...group.map((g) => g.i));
    let swept = false;
    for (let k = last + 1; k < candles.length; k++) {
      if (direction === "LONG" ? candles[k].low < level - tol * 0.25 : candles[k].high > level + tol * 0.25) { swept = true; break; }
    }
    if (swept || out.some((o) => Math.abs(o.level - level) <= tol)) continue;
    out.push({ level, touches: group.length, index: last });
  }
  return out;
}

export interface StopPlanInput {
  direction: Direction;
  entry: number;
  currentStop: number;
  poi: { high: number; low: number };
  tp2: number;
  /** Wick extreme of the LTF liquidity grab (CHoCH sweep / SCOB C2). */
  sweepExtreme?: number;
  /** Validated protected swing price (Protected Low for LONG / Protected High for SHORT). */
  protectedSwing?: number;
  candles: Candle[];
  atr14: number;
  /** ATR + spread buffer from `riskBuffer()`. */
  buffer: number;
  minRr: number;
  widenOnly?: boolean;
}

export interface StopPlan {
  stop: number;
  original: number;
  anchorKind: "LTF_SWEEP" | "PROTECTED_SWING" | "POI_EDGE";
  widened: boolean;
  valid: boolean;
  rr: number;
  notes: string[];
}

export function planInstitutionalStop(p: StopPlanInput): StopPlan {
  const long = p.direction === "LONG";
  const notes: string[] = [];
  let anchorKind: StopPlan["anchorKind"];
  let anchor: number;
  if (p.sweepExtreme != null && Number.isFinite(p.sweepExtreme)) { anchor = p.sweepExtreme; anchorKind = "LTF_SWEEP"; }
  else if (p.protectedSwing != null && Number.isFinite(p.protectedSwing)) { anchor = p.protectedSwing; anchorKind = "PROTECTED_SWING"; }
  else { anchor = long ? p.poi.low : p.poi.high; anchorKind = "POI_EDGE"; }

  let planned = long ? anchor - p.buffer : anchor + p.buffer;

  // ✘ SL inside the POI body / OB 50% / mid-FVG.
  const insidePoi = long ? planned > p.poi.low && planned < p.poi.high : planned < p.poi.high && planned > p.poi.low;
  if (insidePoi) {
    planned = long ? p.poi.low - p.buffer : p.poi.high + p.buffer;
    notes.push("stop sat inside the POI body — moved beyond its far edge");
  }

  // ✘ SL directly behind unswept equal lows / highs.
  const tol = Math.max(p.atr14 * 0.25, 1e-12);
  const reach = p.atr14 * 0.75;
  const pools = findEqualLiquidity(p.candles, p.direction, tol).filter((e) =>
    long ? e.level < p.entry && e.level >= planned - tol && e.level <= planned + reach
         : e.level > p.entry && e.level <= planned + tol && e.level >= planned - reach,
  );
  if (pools.length) {
    const deepest = long ? Math.min(...pools.map((e) => e.level)) : Math.max(...pools.map((e) => e.level));
    const extended = long ? deepest - p.buffer : deepest + p.buffer;
    if (long ? extended < planned : extended > planned) {
      planned = extended;
      notes.push(`unswept equal ${long ? "lows" : "highs"} @ ${Number(deepest.toPrecision(7))} sat just beyond the stop — stop extended past the pool`);
    }
  }

  const widenOnly = p.widenOnly !== false;
  const final = widenOnly ? (long ? Math.min(p.currentStop, planned) : Math.max(p.currentStop, planned)) : planned;
  const widened = Math.abs(final - p.currentStop) > Math.abs(p.entry) * 1e-12;
  const risk = Math.abs(p.entry - final);
  const rr = risk > 0 ? Math.abs(p.tp2 - p.entry) / risk : 0;
  const sideOk = long ? final < p.entry : final > p.entry;
  // The R:R floor only matters when the planner's own widening caused the shortfall.
  const valid = sideOk && (rr >= p.minRr || !widened);
  if (!sideOk) notes.push("stop is on the wrong side of entry");
  else if (rr < p.minRr && widened) notes.push(`R:R ${rr.toFixed(2)} after structural stop is below the ${p.minRr} floor`);
  return { stop: final, original: p.currentStop, anchorKind, widened, valid, rr, notes };
}
