import { Candle, Direction } from "./types";
import { DealingRangeState, InducementState } from "./institutional-types";

/**
 * Calculates Equilibrium (50%) and Optimal Trade Entry (OTE 61.8% - 78.6%, Sweet Spot 70.5%)
 */
export function calculateDealingRange(
  high: number,
  low: number,
  currentPrice: number,
  direction: Direction
): DealingRangeState {
  const range = Math.max(0.00001, high - low);
  const eq = low + range * 0.5;

  let oteLow: number;
  let oteSweet: number;
  let oteHigh: number;

  if (direction === "LONG") {
    oteLow = high - range * 0.618;
    oteSweet = high - range * 0.705;
    oteHigh = high - range * 0.786;
  } else {
    oteLow = low + range * 0.618;
    oteSweet = low + range * 0.705;
    oteHigh = low + range * 0.786;
  }

  const currentZone =
    currentPrice > eq ? "PREMIUM" : currentPrice < eq ? "DISCOUNT" : "EQUILIBRIUM";

  const inOTE =
    direction === "LONG"
      ? currentPrice <= oteLow && currentPrice >= oteHigh
      : currentPrice >= oteLow && currentPrice <= oteHigh;

  return {
    high,
    low,
    equilibrium: eq,
    oteLow,
    oteSweet,
    oteHigh,
    currentZone,
    inOTE,
  };
}

/**
 * Validates Inducement (IDM) Bridge
 * Rejects uninduced early drops as retail traps.
 */
export function validateInducementBridge(
  candles: Candle[],
  poiLevel: number,
  direction: Direction
): InducementState {
  if (candles.length < 10) {
    return { hasInducement: false, level: 0, swept: false, isRetailTrap: true };
  }

  const recent = candles.slice(-25);
  let idmLevel = 0;
  let hasIDM = false;

  if (direction === "LONG") {
    for (let i = 1; i < recent.length - 1; i++) {
      if (recent[i].low < recent[i - 1].low && recent[i].low < recent[i + 1].low) {
        if (recent[i].low > poiLevel) {
          idmLevel = recent[i].low;
          hasIDM = true;
          break;
        }
      }
    }

    if (!hasIDM) {
      return { hasInducement: false, level: 0, swept: false, isRetailTrap: true };
    }

        const swept = recent.some((c) => c.low < idmLevel - 0.0001);
    return {
      hasInducement: true,
      level: idmLevel,
      swept,
      isRetailTrap: !swept,
    };
  } else {
    for (let i = 1; i < recent.length - 1; i++) {
      if (recent[i].high > recent[i - 1].high && recent[i].high > recent[i + 1].high) {
        if (recent[i].high < poiLevel) {
          idmLevel = recent[i].high;
          hasIDM = true;
          break;
        }
      }
    }

    if (!hasIDM) {
      return { hasInducement: false, level: 0, swept: false, isRetailTrap: true };
    }

      const swept = recent.some((c) => c.high > idmLevel + 0.0001);
    return {
      hasInducement: true,
      level: idmLevel,
      swept,
      isRetailTrap: !swept,
    };
  }
}

/** Raised when real candle history cannot establish a usable premium/discount range. */
export class DealingRangeUnavailableError extends RangeError {
  constructor() {
    super("Cannot calculate premium/discount: no valid observed candle range contains current price");
    this.name = "DealingRangeUnavailableError";
  }
}

export interface DealingRangeBounds {
  high: number;
  low: number;
  source: "protected structural range" | "macro dealing range" | "observed candle range";
}

/**
 * Resolve a directionally coherent dealing range.
 * Protected pivots must be confirmed, correctly ordered for the setup direction,
 * contain current price, and have finite positive prices. Otherwise use the
 * validated matrix/macro range; never manufacture bounds around current price.
 */
export function resolveDealingRangeBounds(
  direction: Direction,
  currentPrice: number,
  protectedHigh: { price: number; index: number; ts: number } | undefined,
  protectedLow: { price: number; index: number; ts: number } | undefined,
  macroHigh: number,
  macroLow: number,
): DealingRangeBounds | null {
  const validPair = protectedHigh != null && protectedLow != null &&
    Number.isFinite(protectedHigh.price) && Number.isFinite(protectedLow.price) &&
    protectedHigh.price > protectedLow.price &&
    Number.isInteger(protectedHigh.index) && Number.isInteger(protectedLow.index) &&
    protectedHigh.index >= 0 && protectedLow.index >= 0 &&
    Number.isFinite(protectedHigh.ts) && Number.isFinite(protectedLow.ts) &&
    protectedHigh.ts > 0 && protectedLow.ts > 0 &&
    (direction === "LONG"
      ? protectedLow.index < protectedHigh.index && protectedLow.ts < protectedHigh.ts
      : protectedHigh.index < protectedLow.index && protectedHigh.ts < protectedLow.ts) &&
    Number.isFinite(currentPrice) && currentPrice >= protectedLow.price && currentPrice <= protectedHigh.price;
  if (validPair) {
    return { high: protectedHigh!.price, low: protectedLow!.price, source: "protected structural range" };
  }
  if (Number.isFinite(macroHigh) && Number.isFinite(macroLow) &&
      macroHigh > macroLow && Number.isFinite(currentPrice) &&
      currentPrice >= macroLow && currentPrice <= macroHigh) {
    return { high: macroHigh, low: macroLow, source: "macro dealing range" };
  }
  return null;
}


/**
 * Build a fallback only from real, finite candle extremes. A macro range is
 * included only when it is itself valid and contains the current price.
 * Returns null when the supplied history cannot establish an observed range.
 */
export function resolveObservedDealingRangeBounds(
  currentPrice: number,
  candles: Candle[],
  macroHigh: number,
  macroLow: number,
): DealingRangeBounds | null {
  if (!Number.isFinite(currentPrice) || currentPrice <= 0) return null;
  const validCandles = candles.filter((c) =>
    Number.isFinite(c.high) && Number.isFinite(c.low) &&
    c.high > 0 && c.low > 0 && c.high >= c.low,
  );
  if (validCandles.length === 0) return null;

  const observedHigh = Math.max(...validCandles.map((c) => c.high));
  const observedLow = Math.min(...validCandles.map((c) => c.low));
  if (!(observedHigh > observedLow) ||
      currentPrice < observedLow || currentPrice > observedHigh) return null;

  const validMacro = Number.isFinite(macroHigh) && Number.isFinite(macroLow) &&
    macroHigh > macroLow && macroLow > 0 &&
    currentPrice >= macroLow && currentPrice <= macroHigh;

  return validMacro
    ? {
        high: Math.max(observedHigh, macroHigh),
        low: Math.min(observedLow, macroLow),
        source: "macro dealing range",
      }
    : { high: observedHigh, low: observedLow, source: "observed candle range" };
}
