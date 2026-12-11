/**
 * Diagrams 13 & 14 — Order Block selection rules.
 *
 * A VALID institutional OB meets all three criteria:
 *   1. Liquidity sweep  — the origin block wicked through a prior swing / the candles right before it.
 *   2. Displacement FVG — a real (non-micro) 3-candle imbalance left by the expansion leg.
 *   3. BOS              — a body close through structure (guaranteed by the zones engine).
 * and is NOT spent: the first tap is the valid mitigation, a second separate tap means the resting
 * orders were already processed ("already mitigated / spent zone").
 */
import type { Candle, Direction } from "./types";
import { atr } from "./atr";
import { findSwings } from "./liquidity";
import { detectSMCZones } from "./zones";

export interface ObCriteriaOptions {
  /** Distinct tap episodes allowed (1 = only the current mitigation). */
  maxTaps?: number;
  /** Minimum FVG height as a fraction of ATR(14); filters "efficient pricing / overlapping wicks". */
  minFvgAtr?: number;
}

export interface ObCriteriaResult {
  found: boolean;
  sweep: boolean;
  fvg: boolean;
  bos: boolean;
  tapCount: number;
  spent: boolean;
  passed: boolean;
  failures: string[];
  summary: string;
}

const NOT_FOUND: ObCriteriaResult = {
  found: false, sweep: false, fvg: false, bos: false, tapCount: 0, spent: false, passed: true, failures: [],
  summary: "origin zone not located on the extreme feed — OB criteria skipped",
};

export function evaluateObCriteria(
  candles: Candle[],
  direction: Direction,
  poiTs: number,
  opts: ObCriteriaOptions = {},
): ObCriteriaResult {
  const maxTaps = opts.maxTaps ?? 1;
  const minFvgAtr = opts.minFvgAtr ?? 0.15;
  if (candles.length < 20) return NOT_FOUND;
  const z = detectSMCZones(candles).zones.find((x) => x.direction === direction && x.ts === poiTs);
  if (!z) return NOT_FOUND;

  const a = atr(candles, 14);
  const fvgSize = z.fvg.high - z.fvg.low;
  const fvg = fvgSize > 0 && (a <= 0 || fvgSize >= minFvgAtr * a);
  const bos = z.displacementIndex > z.endIndex && Number.isFinite(z.brokenLevel);

  const { highs, lows } = findSwings(candles);
  const pivots = direction === "LONG" ? lows : highs;
  const swingSweep = pivots.some(
    (p) => p < z.startIndex && p >= z.startIndex - 60 && (direction === "LONG" ? z.low < candles[p].low : z.high > candles[p].high),
  );
  const sweep = z.sweptLiquidity || swingSweep;

  let tapCount = 0;
  let inside = false;
  for (let i = z.displacementIndex + 1; i < candles.length; i++) {
    const c = candles[i];
    const touching = c.low <= z.high && c.high >= z.low;
    if (touching && !inside) tapCount++;
    inside = touching;
  }
  const spent = tapCount > maxTaps;

  const failures: string[] = [];
  if (!sweep) failures.push("no liquidity sweep / inducement (fake OB)");
  if (!fvg) failures.push("no displacement FVG (efficient pricing)");
  if (!bos) failures.push("no BOS through structure");
  if (spent) failures.push(`already mitigated — ${tapCount} separate taps (spent zone)`);
  const passed = failures.length === 0;
  return {
    found: true, sweep, fvg, bos, tapCount, spent, passed, failures,
    summary: passed
      ? `sweep ✓ · FVG ✓ · BOS ✓ · tap ${Math.max(1, tapCount)}/${maxTaps}`
      : failures.join(" · "),
  };
}
