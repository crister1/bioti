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
 * Select the first valid internal liquidity pool formed strictly after BOS.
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
  for (let i = bosIndex + lookback; i < candles.length - lookback; i++) {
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

  // The IDM is the FIRST qualifying post-BOS liquidity swing, not the
  // closest swing found after scanning the entire history. If the first
  // qualifying liquidity pool is an equal-low/high pair, use that pair's
  // shared extreme and the second pivot's confirmation index.
  const tolerance = (poi.top - poi.bottom) * 0.25;
  for (let i = 1; i < candidateSwings.length; i++) {
    const older = candidateSwings[i - 1];
    const newer = candidateSwings[i];
    if (Math.abs(newer.price - older.price) > tolerance) continue;

    const price = direction === "LONG"
      ? Math.min(newer.price, older.price)
      : Math.max(newer.price, older.price);
    const distanceToPoiPercent = direction === "LONG"
      ? ((price - poi.top) / poi.top) * 100
      : ((poi.bottom - price) / poi.bottom) * 100;
    return { price, index: newer.index, isEqualLows: true, distanceToPoiPercent };
  }

  const first = candidateSwings[0];
  const distanceToPoiPercent = direction === "LONG"
    ? ((first.price - poi.top) / poi.top) * 100
    : ((poi.bottom - first.price) / poi.bottom) * 100;
  return { price: first.price, index: first.index, isEqualLows: false, distanceToPoiPercent };
}
