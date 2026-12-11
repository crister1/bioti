/**
 * Diagrams 7, 8, 9 (models 3-4) & 10 — Breaker / Mitigation blocks, Inversion FVG and the Unicorn model.
 *
 *  Breaker    : an opposing OB that FAILED (violent body close through it) after the opposite liquidity was swept.
 *  Mitigation : same failure, but no preceding liquidity sweep.
 *  IFVG       : an FVG closed through by a displacement body — the gap flips polarity.
 *  Unicorn    : Breaker block overlapping a same-direction FVG.
 *
 * `direction` is always the TRADE direction (LONG = bullish breaker / bullish IFVG).
 */
import type { Candle, Direction } from "./types";
import { atr } from "./atr";
import { findSwings } from "./liquidity";
import { detectSMCZones } from "./zones";
import { findLtfSweep, type LtfSweep, type PoiBand } from "./ltf-confirmation";

export interface Band { high: number; low: number; mid: number }

export interface FlipBlock extends Band {
  kind: "BREAKER" | "MITIGATION";
  direction: Direction;
  flipIndex: number;
  sourceTs: number;
  /** Opposite-side liquidity was swept between the failed OB and the flip. */
  swept: boolean;
  tapped: boolean;
}

export interface Ifvg extends Band {
  direction: Direction;
  fvgIndex: number;
  inversionIndex: number;
  tapped: boolean;
}

export interface FlipOptions { dispAtr?: number }

export function detectFlipBlocks(candles: Candle[], direction: Direction, opts: FlipOptions = {}): FlipBlock[] {
  const out: FlipBlock[] = [];
  if (candles.length < 30) return out;
  const a = atr(candles, 14);
  const dispAtr = opts.dispAtr ?? 1.0;
  const source: Direction = direction === "LONG" ? "SHORT" : "LONG"; // failed supply → bullish flip
  const { highs, lows } = findSwings(candles);
  const pivots = direction === "LONG" ? lows : highs;

  for (const z of detectSMCZones(candles).zones) {
    if (z.direction !== source) continue;
    if (out.some((o) => o.sourceTs === z.ts)) continue; // several displacement candles can share one origin block
    let flip = -1;
    for (let i = z.endIndex + 1; i < candles.length; i++) {
      const c = candles[i];
      const body = Math.abs(c.close - c.open);
      const through = direction === "LONG" ? c.close > z.high && c.close > c.open : c.close < z.low && c.close < c.open;
      if (through && (a <= 0 || body >= dispAtr * a)) { flip = i; break; }
    }
    if (flip < 0) continue;

    // Liquidity on the trade side swept between the failed OB and the flip → Breaker, else Mitigation.
    const priorPivot = pivots.filter((p) => p < z.endIndex).at(-1);
    let extreme = direction === "LONG" ? Infinity : -Infinity;
    for (let i = z.endIndex + 1; i < flip; i++) {
      extreme = direction === "LONG" ? Math.min(extreme, candles[i].low) : Math.max(extreme, candles[i].high);
    }
    const swept =
      priorPivot != null &&
      Number.isFinite(extreme) &&
      (direction === "LONG" ? extreme < candles[priorPivot].low : extreme > candles[priorPivot].high);

    // The flipped block dies if price later closes through its far side.
    let dead = false;
    let tapped = false;
    for (let i = flip + 1; i < candles.length; i++) {
      const c = candles[i];
      if (direction === "LONG" ? c.close < z.low : c.close > z.high) { dead = true; break; }
      if (c.low <= z.high && c.high >= z.low) tapped = true;
    }
    if (dead) continue;
    out.push({
      kind: swept ? "BREAKER" : "MITIGATION",
      direction, high: z.high, low: z.low, mid: z.mid, flipIndex: flip, sourceTs: z.ts, swept, tapped,
    });
  }
  return out.sort((x, y) => y.flipIndex - x.flipIndex);
}

export function detectIfvg(candles: Candle[], direction: Direction, opts: FlipOptions = {}): Ifvg[] {
  const out: Ifvg[] = [];
  const win = candles.slice(-200);
  const offset = candles.length - win.length;
  if (win.length < 20) return out;
  const a = atr(win, 14);
  const dispAtr = opts.dispAtr ?? 0.8;
  const minGap = a * 0.1;

  for (let i = 2; i < win.length - 1; i++) {
    const c0 = win[i - 2];
    const c2 = win[i];
    // LONG trade → source gap is BEARISH (c2.high < c0.low); SHORT trade → source gap is BULLISH.
    const gap =
      direction === "LONG"
        ? c2.high < c0.low ? { low: c2.high, high: c0.low } : null
        : c2.low > c0.high ? { low: c0.high, high: c2.low } : null;
    if (!gap || gap.high - gap.low < minGap) continue;

    let inv = -1;
    for (let j = i + 1; j < win.length; j++) {
      const c = win[j];
      const closedThrough = direction === "LONG" ? c.close > gap.high : c.close < gap.low;
      if (!closedThrough) continue;
      const body = Math.abs(c.close - c.open);
      const dirOk = direction === "LONG" ? c.close > c.open : c.close < c.open;
      if (dirOk && (a <= 0 || body >= dispAtr * a)) inv = j;
      break; // the first close through decides: displacement = IFVG, drift = just a filled gap
    }
    if (inv < 0) continue;

    let dead = false;
    let tapped = false;
    for (let j = inv + 1; j < win.length; j++) {
      const c = win[j];
      if (direction === "LONG" ? c.close < gap.low : c.close > gap.high) { dead = true; break; }
      if (c.low <= gap.high && c.high >= gap.low) tapped = true;
    }
    if (dead) continue;
    out.push({ ...gap, mid: (gap.high + gap.low) / 2, direction, fvgIndex: i + offset, inversionIndex: inv + offset, tapped });
  }
  return out.sort((x, y) => y.inversionIndex - x.inversionIndex);
}

export interface FlipEntryModel {
  model: "UNICORN" | "IFVG";
  zone: Band;
  entryConservative: number;
  entryAggressive: number;
  /** Stop anchor = the liquidity-grab wick that preceded the model. */
  anchor: number;
  formedIndex: number;
  retested: boolean;
  sweep: LtfSweep;
}

/** Bullish (LONG) / bearish (SHORT) same-direction FVGs near a candle index. */
function fvgsNear(c: Candle[], direction: Direction, lo: number, hi: number): Band[] {
  const out: Band[] = [];
  for (let i = Math.max(2, lo); i <= Math.min(c.length - 1, hi); i++) {
    const a = c[i - 2];
    const b = c[i];
    if (direction === "LONG" && b.low > a.high) out.push({ low: a.high, high: b.low, mid: (a.high + b.low) / 2 });
    if (direction === "SHORT" && b.high < a.low) out.push({ low: b.high, high: a.low, mid: (b.high + a.low) / 2 });
  }
  return out;
}

/**
 * Looks for an LTF entry model that formed AFTER a liquidity sweep at the HTF POI.
 * Unicorn (breaker ∩ FVG) outranks IFVG. Returns null when nothing valid printed in the last `windowBars`.
 */
export function evaluateFlipEntryModels(
  candles: Candle[],
  direction: Direction,
  poi: PoiBand,
  tol: number,
  windowBars = 30,
): FlipEntryModel | null {
  const n = candles.length;
  if (n < 40) return null;
  const recentFrom = n - windowBars;
  const last = candles[n - 1];
  const farEdgeBroken = (z: Band) => (direction === "LONG" ? last.close < z.low : last.close > z.high);
  const retestedIn = (z: Band, from: number) => {
    for (let i = Math.max(from + 1, 0); i < n; i++) if (candles[i].low <= z.high && candles[i].high >= z.low) return true;
    return false;
  };
  const proximal = (z: Band) => (direction === "LONG" ? z.high : z.low);

  // --- Unicorn -----------------------------------------------------------
  for (const b of detectFlipBlocks(candles, direction)) {
    if (b.flipIndex < recentFrom) continue;
    const sweep = findLtfSweep(candles, direction, poi, tol, Math.max(0, recentFrom - 2), b.flipIndex);
    if (!sweep) continue;
    for (const f of fvgsNear(candles, direction, b.flipIndex, b.flipIndex + 3)) {
      const hi = Math.min(b.high, f.high);
      const lo = Math.max(b.low, f.low);
      if (!(hi > lo)) continue;
      const zone: Band = { high: hi, low: lo, mid: (hi + lo) / 2 };
      if (farEdgeBroken(zone)) continue;
      return {
        model: "UNICORN", zone, entryConservative: zone.mid, entryAggressive: proximal(zone),
        anchor: sweep.extreme, formedIndex: b.flipIndex, retested: retestedIn(zone, b.flipIndex), sweep,
      };
    }
  }

  // --- IFVG --------------------------------------------------------------
  for (const g of detectIfvg(candles, direction)) {
    if (g.inversionIndex < recentFrom) continue;
    const sweep = findLtfSweep(candles, direction, poi, tol, Math.max(0, recentFrom - 2), g.inversionIndex);
    if (!sweep) continue;
    const zone: Band = { high: g.high, low: g.low, mid: g.mid };
    if (farEdgeBroken(zone)) continue;
    return {
      model: "IFVG", zone, entryConservative: zone.mid, entryAggressive: proximal(zone),
      anchor: sweep.extreme, formedIndex: g.inversionIndex, retested: g.tapped, sweep,
    };
  }
  return null;
}
