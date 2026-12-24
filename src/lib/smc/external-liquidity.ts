import type { Candle } from "./types";
import { findSwings } from "./liquidity";
import { structuralBias } from "./bias";
import type { ProtectedLevels, StructuralLevel } from "./institutional";

/** Utility retained for direct chronology tests; not part of protected-swing qualification. */
export function externalPoolWasAlreadySwept(
  candles: Candle[],
  side: "LOW" | "HIGH",
  poolPrice: number,
  poolIndex: number,
  candidateIndex: number,
  tolerance: number,
): boolean {
  if (poolIndex + 1 >= candidateIndex) return false;
  for (let i = poolIndex + 1; i < candidateIndex; i++) {
    if (side === "LOW" ? candles[i].low < poolPrice - tolerance : candles[i].high > poolPrice + tolerance) {
      return true;
    }
  }
  return false;
}

/**
 * Closed-candle protected-swing state machine.
 *
 * LOW: a confirmed swing low sweeps the immediately preceding confirmed swing
 * low, then a later closed candle closes above the highest intervening swing
 * high. HIGH is the exact inverse. Failed swings remain weak liquidity targets.
 */
export function validateExternalProtectedLevels(candles: Candle[]): ProtectedLevels {
  const out: ProtectedLevels = { engineered: [] };
  if (candles.length < 5) return out;

  const { highs, lows } = findSwings(candles);
  const promotedLows = new Set<number>();
  const promotedHighs = new Set<number>();

  const resolveSide = (
    side: "LOW" | "HIGH",
    pivots: number[],
    opposing: number[],
  ): StructuralLevel | undefined => {
    let active: StructuralLevel | undefined;

    for (let p = 1; p < pivots.length; p++) {
      const previousIndex = pivots[p - 1];
      const candidateIndex = pivots[p];
      const previousPrice = side === "LOW"
        ? candles[previousIndex].low
        : candles[previousIndex].high;
      const candidatePrice = side === "LOW"
        ? candles[candidateIndex].low
        : candles[candidateIndex].high;
      const swept = side === "LOW"
        ? candidatePrice < previousPrice
        : candidatePrice > previousPrice;
      if (!swept) continue;

      const intervening = opposing.filter((index) =>
        index > previousIndex && index < candidateIndex);
      if (!intervening.length) continue;
      const structureIndex = side === "LOW"
        ? intervening.reduce((best, index) =>
            candles[index].high > candles[best].high ? index : best, intervening[0])
        : intervening.reduce((best, index) =>
            candles[index].low < candles[best].low ? index : best, intervening[0]);
      const structureLevel = side === "LOW"
        ? candles[structureIndex].high
        : candles[structureIndex].low;

      // findSwings confirms a pivot only after two right-hand candles.
      // Start checking for the required body close after that confirmation.
      let confirmationIndex = -1;
      for (let i = candidateIndex + 3; i < candles.length; i++) {
        const confirmed = side === "LOW"
          ? candles[i].close > structureLevel
          : candles[i].close < structureLevel;
        if (confirmed) {
          confirmationIndex = i;
          break;
        }
      }
      if (confirmationIndex < 0) continue;

      // A subsequent body close through the candidate invalidates protection.
      const invalidated = candles.slice(confirmationIndex + 1).some((c) =>
        side === "LOW" ? c.close < candidatePrice : c.close > candidatePrice);
      if (invalidated) continue;

      active = {
        price: candidatePrice,
        index: candidateIndex,
        ts: candles[candidateIndex].ts,
        bosTs: candles[confirmationIndex].ts,
        side,
        tag: side === "LOW" ? "PROTECTED_LOW" : "PROTECTED_HIGH",
        idmTarget: false,
      };
      (side === "LOW" ? promotedLows : promotedHighs).add(candidateIndex);
    }
    return active;
  };

  out.protectedLow = resolveSide("LOW", lows, highs);
  out.protectedHigh = resolveSide("HIGH", highs, lows);

  // BOS continuation refreshes the active protected boundary to the extreme
  // formed since the previous BOS. Keep the opposite boundary from the sweep
  // qualification above so the dealing range remains anchored to confirmed structure.
  const trend = structuralBias(candles);
  if (trend.dir === "LONG" && trend.protectedLow != null && trend.protectedLowIndex != null) {
    const index = trend.protectedLowIndex;
    if (!out.protectedLow || index >= out.protectedLow.index) {
      out.protectedLow = {
        price: trend.protectedLow,
        index,
        ts: candles[index].ts,
        bosTs: trend.ts,
        side: "LOW",
        tag: "PROTECTED_LOW",
        idmTarget: false,
      };
      out.engineered = out.engineered.filter((level) => level.index !== index);
    }
  } else if (trend.dir === "SHORT" && trend.protectedHigh != null && trend.protectedHighIndex != null) {
    const index = trend.protectedHighIndex;
    if (!out.protectedHigh || index >= out.protectedHigh.index) {
      out.protectedHigh = {
        price: trend.protectedHigh,
        index,
        ts: candles[index].ts,
        bosTs: trend.ts,
        side: "HIGH",
        tag: "PROTECTED_HIGH",
        idmTarget: false,
      };
      out.engineered = out.engineered.filter((level) => level.index !== index);
    }
  }

  for (const index of lows) {
    if (promotedLows.has(index)) continue;
    out.engineered.push({
      price: candles[index].low,
      index,
      ts: candles[index].ts,
      side: "LOW",
      tag: "ENGINEERED_LIQUIDITY",
      idmTarget: true,
    });
  }
  for (const index of highs) {
    if (promotedHighs.has(index)) continue;
    out.engineered.push({
      price: candles[index].high,
      index,
      ts: candles[index].ts,
      side: "HIGH",
      tag: "ENGINEERED_LIQUIDITY",
      idmTarget: true,
    });
  }
  if (trend.dir === "LONG" && trend.protectedLowIndex != null) {
    out.engineered = out.engineered.filter((level) => level.index !== trend.protectedLowIndex);
  } else if (trend.dir === "SHORT" && trend.protectedHighIndex != null) {
    out.engineered = out.engineered.filter((level) => level.index !== trend.protectedHighIndex);
  }
  out.engineered.sort((a, b) => a.index - b.index);
  return out;
}
