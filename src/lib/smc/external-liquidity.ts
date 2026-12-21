import type { Candle } from "./types";
import type { ProtectedLevels, StructuralLevel } from "./institutional";
import { findSwings } from "./liquidity";

function pipSize(price: number): number {
  if (!(price > 0) || !Number.isFinite(price)) return 0.0001;
  return Math.pow(10, Math.floor(Math.log10(price)) - 4);
}

/**
 * Setup 2 only: qualify a protected HTF extreme after it raids either:
 * - a confirmed external HTF swing (the prior 20-bar dealing-range extreme), or
 * - an established equal-high/equal-low pool made from at least two confirmed pivots.
 *
 * The raid must reject back inside within three HTF candles and then produce a body-close
 * BOS beyond the nearest opposing confirmed pivot. Unswept BOS origins are never promoted.
 */
export function validateExternalProtectedLevels(candles: Candle[]): ProtectedLevels {
  const out: ProtectedLevels = { engineered: [] };
  if (candles.length < 30) return out;
  const { highs, lows } = findSwings(candles);
  const lastClose = candles[candles.length - 1].close;
  const tolerance = pipSize(lastClose) * 2;
  const externalWindow = 20;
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
      const start = Math.max(0, index - externalWindow);
      if (index - start < 5) continue;

      // Confirmed external swing: the prior pivot is the dealing-range extreme
      // over the 20 HTF candles preceding the candidate.
      let sweptExternal = false;
      let sweptPoolPrice: number | undefined;
      for (let q = 0; q < p; q++) {
        const priorIndex = pivots[q];
        if (priorIndex < start) continue;
        const pool = priceAt(priorIndex);
        const isRangeExtreme = side === "LOW"
          ? pool <= externalExtreme(start, index - 1) + tolerance
          : pool >= externalExtreme(start, index - 1) - tolerance;
        const breached = side === "LOW" ? tip < pool - tolerance : tip > pool + tolerance;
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
          const breached = side === "LOW" ? tip < pool - tolerance : tip > pool + tolerance;
          if (breached) { sweptEqualPool = true; sweptPoolPrice = pool; break; }
        }
      }
      if (!sweptExternal && !sweptEqualPool) continue;

      if (!sweptExternal && !sweptEqualPool) continue;
      if (sweptPoolPrice == null) continue;
      // Rejection must reclaim the swept pool itself, not merely close away from the wick tip.
      const rejected = candles.slice(index, Math.min(candles.length, index + rejectBars + 1))
        .some(c => side === "LOW" ? c.close > sweptPoolPrice! : c.close < sweptPoolPrice!);
      if (!rejected) continue;

      const opposingIndex = [...opposite].reverse().find(i => i < index);
      if (opposingIndex == null) continue;
      const bosLevel = side === "LOW" ? candles[opposingIndex].high : candles[opposingIndex].low;
      let bosIndex = -1;
      for (let j = index + 1; j < candles.length; j++) {
        const invalidated = side === "LOW" ? candles[j].close < tip : candles[j].close > tip;
        if (invalidated) break;
        const broke = side === "LOW" ? candles[j].close > bosLevel : candles[j].close < bosLevel;
        if (broke) { bosIndex = j; break; }
      }
      if (bosIndex < 0) continue;
      // A later body close through the candidate invalidates the protected level.
      const invalidatedAfterBos = candles.slice(bosIndex + 1)
        .some(c => side === "LOW" ? c.close < tip : c.close > tip);
      if (invalidatedAfterBos) continue;
      candidates.push({
        price: tip, index, ts: candles[index].ts, side,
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
