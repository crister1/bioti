import type { Candle } from "./types";
import { findProtectedBosIndex, findProtectedRejectionIndex, sweepsLiquidityPool, wasPoolAlreadySwept, type ProtectedLevels, type StructuralLevel } from "./institutional-structure";
import { findSwings } from "./liquidity";

function pipSize(price: number): number {
  if (!(price > 0) || !Number.isFinite(price)) return 0.0001;
  return Math.pow(10, Math.floor(Math.log10(price)) - 4);
}

/** Whether an external liquidity pool was raided before the candidate pivot formed. */
export function externalPoolWasAlreadySwept(
  candles: Candle[],
  side: "LOW" | "HIGH",
  poolPrice: number,
  poolIndex: number,
  candidateIndex: number,
  tolerance: number,
): boolean {
  if (poolIndex + 1 >= candidateIndex) return false;
  let laterMinimum = Infinity;
  let laterMaximum = -Infinity;
  for (let i = poolIndex + 1; i < candidateIndex; i++) {
    laterMinimum = Math.min(laterMinimum, candles[i].low);
    laterMaximum = Math.max(laterMaximum, candles[i].high);
  }
  return wasPoolAlreadySwept(side, poolPrice, laterMinimum, laterMaximum, tolerance);
}

/**
 * Setup 2 only: qualify a protected HTF extreme after it raids either:
 * - a confirmed external HTF swing (the prior extreme across all available HTF history), or
 * - an established equal-high/equal-low pool made from at least two confirmed pivots.
 *
 * The raid must reject back inside within three HTF candles and then produce a body-close
 * BOS beyond the nearest opposing confirmed pivot. Unswept BOS origins are never promoted.
 */
export function validateExternalProtectedLevels(candles: Candle[]): ProtectedLevels {
  const out: ProtectedLevels = { engineered: [] };
  // Let the structural evidence determine sufficiency; do not impose a fixed history window.
  if (candles.length < 5) return out;
  const { highs, lows } = findSwings(candles);
  const lastClose = candles[candles.length - 1].close;
  const tolerance = pipSize(lastClose) * 2;
  const rejectBars = 3;

  const validateSide = (side: "LOW" | "HIGH"): StructuralLevel | undefined => {
    const pivots = side === "LOW" ? lows : highs;
    const opposite = side === "LOW" ? highs : lows;
    const priceAt = (index: number) => side === "LOW" ? candles[index].low : candles[index].high;
    const externalExtreme = (from: number, to: number) => {
      let value = side === "LOW" ? Infinity : -Infinity;
      for (let i = from; i <= to; i++) value = side === "LOW"
        ? Math.min(value, candles[i].low)
        : Math.max(value, candles[i].high);
      return value;
    };
    const candidates: StructuralLevel[] = [];

    for (let p = 0; p < pivots.length; p++) {
      const index = pivots[p];
      const tip = priceAt(index);
      // External liquidity is evaluated against the complete supplied HTF history.
      const start = 0;
      if (index - start < 5) continue;

      // Confirmed external swing: the prior pivot is the dealing-range extreme
      // across all HTF candles available before the candidate.
      let sweptExternal = false;
      let sweptPoolPrice: number | undefined;
      for (let q = 0; q < p; q++) {
        const priorIndex = pivots[q];
        if (priorIndex < start) continue;
        const pool = priceAt(priorIndex);
        if (externalPoolWasAlreadySwept(candles, side, pool, priorIndex, index, tolerance)) continue;
        const isRangeExtreme = side === "LOW"
          ? pool <= externalExtreme(start, index - 1) + tolerance
          : pool >= externalExtreme(start, index - 1) - tolerance;
        const breached = sweepsLiquidityPool(side, tip, pool, tolerance);
        if (isRangeExtreme && breached) { sweptExternal = true; sweptPoolPrice = pool; break; }
      }

      // Established EQH/EQL: at least two prior confirmed pivots form a tight pool,
      // and the candidate wick runs that pool before rejecting back inside.
      let sweptEqualPool = false;
      for (let q = 1; q < p && !sweptEqualPool; q++) {
        const poolA = priceAt(pivots[q]);
        if (pivots[q] < start) continue;
        for (let r = 0; r < q; r++) {
          if (pivots[r] < start) continue;
          const poolB = priceAt(pivots[r]);
          if (Math.abs(poolA - poolB) > tolerance) continue;
          const pool = (poolA + poolB) / 2;
          // The pool becomes established at the later of its two pivots.
          const poolFormedAt = Math.max(pivots[r], pivots[q]);
          if (externalPoolWasAlreadySwept(candles, side, pool, poolFormedAt, index, tolerance)) continue;
          const breached = sweepsLiquidityPool(side, tip, pool, tolerance);
          if (breached) { sweptEqualPool = true; sweptPoolPrice = pool; break; }
        }
      }
      if (!sweptExternal && !sweptEqualPool) continue;
      if (sweptPoolPrice == null) continue;
      // Rejection must reclaim the swept pool itself, not merely close away from the wick tip.
      const rejectionIndex = findProtectedRejectionIndex(
        candles, side, index, tip, sweptPoolPrice, tolerance, rejectBars
      );
      if (rejectionIndex < 0) continue;

      const opposingIndex = [...opposite].reverse().find(i => i < index);
      if (opposingIndex == null) continue;
      const bosLevel = side === "LOW" ? candles[opposingIndex].high : candles[opposingIndex].low;
      const bosIndex = findProtectedBosIndex(candles, side, index, tip, bosLevel, rejectionIndex, tolerance);
      if (bosIndex < 0) continue;
      // A later body close through the candidate invalidates the protected level.
      const invalidatedAfterBos = candles.slice(bosIndex + 1)
        .some(c => side === "LOW" ? c.close < tip : c.close > tip);
      if (invalidatedAfterBos) continue;
      candidates.push({
        price: tip, index, ts: candles[index].ts, bosTs: candles[bosIndex].ts, side,
        tag: side === "LOW" ? "PROTECTED_LOW" : "PROTECTED_HIGH",
        idmTarget: false,
      });
    }

    return candidates.at(-1);
  };

  out.protectedLow = validateSide("LOW");
  out.protectedHigh = validateSide("HIGH");
  return out;
}
