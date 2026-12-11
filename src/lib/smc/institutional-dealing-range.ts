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

    const swept = recent.some((c) => c.low < idmLevel - 0.0001 && c.low >= poiLevel);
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

    const swept = recent.some((c) => c.high > idmLevel + 0.0001 && c.high <= poiLevel);
    return {
      hasInducement: true,
      level: idmLevel,
      swept,
      isRetailTrap: !swept,
    };
  }
}
