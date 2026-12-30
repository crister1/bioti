import type { Candle, Direction } from "./types";

export interface PointOfInterest {
  top: number;
  bottom: number;
}

export interface ValidInducement {
  price: number;
  index: number;
  isEqualLows: boolean;
  distanceToPoiPercent: number;
}

/**
 * Select the nearest valid internal liquidity pool formed strictly after BOS.
 * LONG uses confirmed swing lows above the bullish POI; SHORT mirrors this
 * with confirmed swing highs below the bearish POI.
 *
 * A pivot is only available after all right-hand confirmation candles close.
 */
export function findBestInducementForPOI(
  candles: Candle[],
  poi: PointOfInterest,
  bosIndex: number,
  direction: Direction,
  lookback = 2,
): ValidInducement | null {
  if (
    !Number.isInteger(bosIndex) ||
    bosIndex < 0 ||
    !Number.isInteger(lookback) ||
    lookback < 1 ||
    !Number.isFinite(poi.top) ||
    !Number.isFinite(poi.bottom) ||
    poi.bottom <= 0 ||
    poi.top <= poi.bottom ||
    bosIndex >= candles.length - lookback - 1
  ) return null;

  const candidateSwings: { price: number; index: number }[] = [];
  for (let i = bosIndex + lookback + 1; i < candles.length - lookback; i++) {
    const price = direction === "LONG" ? candles[i].low : candles[i].high;
    const sitsOnCorrectSide = direction === "LONG" ? price > poi.top : price < poi.bottom;
    if (!sitsOnCorrectSide) continue;

    let isSwing = true;
    for (let j = 1; j <= lookback; j++) {
      const before = direction === "LONG" ? candles[i - j].low : candles[i - j].high;
      const after = direction === "LONG" ? candles[i + j].low : candles[i + j].high;
      if (direction === "LONG" ? before <= price || after <= price : before >= price || after >= price) {
        isSwing = false;
        break;
      }
    }
    if (isSwing) candidateSwings.push({ price, index: i });
  }

  if (candidateSwings.length === 0) return null;

  // Equal-low/high tolerance is 25% of the POI height.
  const tolerance = (poi.top - poi.bottom) * 0.25;
  for (let i = candidateSwings.length - 1; i > 0; i--) {
    const newer = candidateSwings[i];
    const older = candidateSwings[i - 1];
    if (Math.abs(newer.price - older.price) <= tolerance) {
      const price = direction === "LONG"
        ? Math.min(newer.price, older.price)
        : Math.max(newer.price, older.price);
      const distanceToPoiPercent = direction === "LONG"
        ? ((price - poi.top) / poi.top) * 100
        : ((poi.bottom - price) / poi.bottom) * 100;
      return { price, index: newer.index, isEqualLows: true, distanceToPoiPercent };
    }
  }

  // Closest valid swing: lowest low above LONG POI, highest high below SHORT POI.
  const best = candidateSwings.reduce((closest, current) =>
    direction === "LONG"
      ? current.price < closest.price ? current : closest
      : current.price > closest.price ? current : closest,
  );
  const distanceToPoiPercent = direction === "LONG"
    ? ((best.price - poi.top) / poi.top) * 100
    : ((poi.bottom - best.price) / poi.bottom) * 100;
  return { price: best.price, index: best.index, isEqualLows: false, distanceToPoiPercent };
}
