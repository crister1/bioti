import type { Candle } from "./types";
import { findSwings } from "./liquidity";

/**
 * SHALLOW STRUCTURE FILTER
 * ------------------------
 * A structural point only qualifies as a CHoCH reference when the pullback that
 * produced it actually retraced a meaningful share of the impulse leg that came
 * before it.
 *
 *   Impulse Leg      = start of the move -> its absolute peak/trough
 *   Pullback Depth % = (Pullback Distance / Impulse Leg Range) * 100
 *
 * Anything shallower than MIN_PULLBACK_DEPTH is a liquidity-engineering trap:
 * breaking it is NOT a change of character, it is noise. This matters most on
 * M5/M15 where micro pullbacks print constantly.
 */
export const MIN_PULLBACK_DEPTH = 0.382;

export interface StructureDepth {
  isValidForChoch: boolean;
  depth: number;
  impulseRange: number;
  pullback: number;
  reason: string;
}

const shallow = (depth: number, impulseRange: number, pullback: number): StructureDepth => ({
  isValidForChoch: false,
  depth,
  impulseRange,
  pullback,
  reason: `Shallow pullback trap — ${(depth * 100).toFixed(1)}% retrace (min ${(MIN_PULLBACK_DEPTH * 100).toFixed(1)}%)`,
});

/**
 * Depth of the pullback that produced the structural point at `pivotIdx`.
 *
 * kind "HL" — a Higher Low in an uptrend: impulse runs low -> high, the pullback
 * is high -> pivot low.
 * kind "LH" — a Lower High in a downtrend: mirrored.
 */
export function structurePointDepth(
  candles: Candle[],
  pivotIdx: number,
  kind: "HL" | "LH",
  minDepth: number = MIN_PULLBACK_DEPTH,
): StructureDepth {
  const unknown: StructureDepth = {
    isValidForChoch: true,
    depth: 1,
    impulseRange: 0,
    pullback: 0,
    reason: "Impulse leg not measurable — depth filter skipped",
  };
  if (pivotIdx <= 2 || pivotIdx >= candles.length) return unknown;

  const { highs, lows } = findSwings(candles);
  // Peak/trough that terminated the impulse leg (immediately before the pullback).
  const peakPivots = (kind === "HL" ? highs : lows).filter((i) => i < pivotIdx);
  const peakIdx = peakPivots.at(-1);
  if (peakIdx == null) return unknown;
  // Where the impulse leg started: the opposite pivot before that peak.
  const startPivots = (kind === "HL" ? lows : highs).filter((i) => i < peakIdx);
  const startIdx = startPivots.at(-1);
  if (startIdx == null) return unknown;

  let impulseRange: number;
  let pullback: number;
  if (kind === "HL") {
    // Uptrend impulse: startLow -> peakHigh, pullback back down to the pivot low.
    let peak = -Infinity;
    for (let i = startIdx; i <= peakIdx; i++) peak = Math.max(peak, candles[i].high);
    let start = Infinity;
    for (let i = startIdx; i <= peakIdx; i++) start = Math.min(start, candles[i].low);
    impulseRange = peak - start;
    pullback = peak - candles[pivotIdx].low;
  } else {
    let trough = Infinity;
    for (let i = startIdx; i <= peakIdx; i++) trough = Math.min(trough, candles[i].low);
    let start = -Infinity;
    for (let i = startIdx; i <= peakIdx; i++) start = Math.max(start, candles[i].high);
    impulseRange = start - trough;
    pullback = candles[pivotIdx].high - trough;
  }

  if (!(impulseRange > 0) || !Number.isFinite(pullback)) return unknown;
  const depth = pullback / impulseRange;
  if (depth < minDepth) return shallow(depth, impulseRange, pullback);
  return {
    isValidForChoch: true,
    depth,
    impulseRange,
    pullback,
    reason: `Deep pullback — ${(depth * 100).toFixed(1)}% of the impulse leg`,
  };
}

/**
 * Same test when only the PRICE of the structural point is known: locate the
 * candle that printed that exact extreme (searching backwards from `before`).
 */
export function structureLevelDepth(
  candles: Candle[],
  level: number,
  kind: "HL" | "LH",
  before: number,
  minDepth: number = MIN_PULLBACK_DEPTH,
): StructureDepth {
  let pivotIdx = -1;
  for (let i = Math.min(before, candles.length - 1); i >= 0; i--) {
    const v = kind === "HL" ? candles[i].low : candles[i].high;
    if (v === level) { pivotIdx = i; break; }
  }
  if (pivotIdx < 0) {
    return { isValidForChoch: true, depth: 1, impulseRange: 0, pullback: 0, reason: "Structure point not locatable — depth filter skipped" };
  }
  return structurePointDepth(candles, pivotIdx, kind, minDepth);
}
