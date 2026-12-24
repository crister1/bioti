import type { Candle } from "./types";
import { findProtectedBosIndex, findProtectedRejectionIndex, sweepsLiquidityPool, wasPoolAlreadySwept, type ProtectedLevels, type StructuralLevel } from "./institutional";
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
/**
 * Protected swing state machine.
 *
 * A low is promoted only after it sweeps the immediately preceding confirmed
 * swing low and a later CLOSED candle body closes above the highest intervening
 * swing high. Highs use the exact inverse. Swings that do not complete this
 * sequence remain engineered/weak liquidity targets.
 */
export function validateExternalProtectedLevels(candles: Candle[]): ProtectedLevels {
  const out: ProtectedLevels = { engineered: [] };
  if (candles.length < 5) return out;

  const { highs, lows } = findSwings(candles);
  const protectedLowIndices = new Set<number>();
  const protectedHighIndices = new Set<number>();

  const resolveSide = (side: "LOW" | "HIGH", pivots: number[], opposing: number[]): StructuralLevel | undefined => {
    let active: StructuralLevel | undefined;
    for (let p = 1; p < pivots.length; p++) {
      const previous = pivots[p - 1];
      const candidate = pivots[p];
      const previousPrice = side === "LOW" ? candles[previous].low : candles[previous].high;
      const candidatePrice = side === "LOW" ? candles[candidate].low : candles[candidate].high;
      const swept = side === "LOW" ? candidatePrice < previousPrice : candidatePrice > previousPrice;
      if (!swept) continue;

      const between = opposing.filter((index) => index > previous && index < candidate);
      if (!between.length) continue;
      const interveningIndex = side === "LOW"
        ? between.reduce((best, index) => candles[index].high > candles[best].high ? index : best, between[0])
        : between.reduce((best, index) => candles[index].low < candles[best].low ? index : best, between[0]);
      const interveningLevel = side === "LOW"
        ? candles[interveningIndex].high
        : candles[interveningIndex].low;

      // Candidate pivot is not knowable until its two right-hand candles close.
      let confirmationIndex = -1;
      for (let i = candidate + 3; i < candles.length; i++) {
        const closesBeyond = side === "LOW"
          ? candles[i].close > interveningLevel
          : candles[i].close < interveningLevel;
        if (closesBeyond) { confirmationIndex = i; break; }
      }
      if (confirmationIndex < 0) continue;

      // A later body close through the candidate invalidates this protected swing.
      const invalidated = candles.slice(confirmationIndex + 1).some((c) =>
        side === "LOW" ? c.close < candidatePrice : c.close > candidatePrice);
      if (invalidated) continue;

      const level: StructuralLevel = {
        price: candidatePrice,
        index: candidate,
        ts: candles[candidate].ts,
        bosTs: candles[confirmationIndex].ts,
        side,
        tag: side === "LOW" ? "PROTECTED_LOW" : "PROTECTED_HIGH",
        idmTarget: false,
      };
      active = level;
      (side === "LOW" ? protectedLowIndices : protectedHighIndices).add(candidate);
    }
    return active;
  };

  out.protectedLow = resolveSide("LOW", lows, highs);
  out.protectedHigh = resolveSide("HIGH", highs, lows);

  // Any confirmed swing not promoted by the sweep -> opposing body-close sequence
  // remains weak/engineered liquidity and is available as a target.
  for (const index of lows) {
    if (protectedLowIndices.has(index)) continue;
    out.engineered.push({
      price: candles[index].low, index, ts: candles[index].ts, side: "LOW",
      tag: "ENGINEERED_LIQUIDITY", idmTarget: true,
    });
  }
  for (const index of highs) {
    if (protectedHighIndices.has(index)) continue;
    out.engineered.push({
      price: candles[index].high, index, ts: candles[index].ts, side: "HIGH",
      tag: "ENGINEERED_LIQUIDITY", idmTarget: true,
    });
  }
  out.engineered.sort((a, b) => a.index - b.index);
  return out;
}
