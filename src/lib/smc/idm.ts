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
      if (direction === "LONG" ? before < price || after < price : before > price || after > price) {
        isSwing = false;
        break;
      }
    }
    if (isSwing) candidateSwings.push({ price, index: i });
  }

  if (candidateSwings.length === 0) return null;

  // The IDM is the FIRST qualifying post-BOS liquidity swing, not the
  // closest swing found after scanning the entire history. Only the first
  // chronological pair may qualify as an equal-low/high liquidity pool.
  // Price-scale tolerance independent of the width of the selected OB.
  const referencePrice = Math.abs(candidateSwings[0].price);
  const tolerance = Math.max(referencePrice * 0.0005, Number.EPSILON * referencePrice * 16);
  const first = candidateSwings[0];
  const second = candidateSwings[1];
  if (second && Math.abs(second.price - first.price) <= tolerance) {
    const price = direction === "LONG"
      ? Math.min(second.price, first.price)
      : Math.max(second.price, first.price);
    const distanceToPoiPercent = direction === "LONG"
      ? ((price - poi.top) / poi.top) * 100
      : ((poi.bottom - price) / poi.bottom) * 100;
    return { price, index: second.index, isEqualLows: true, distanceToPoiPercent };
  }

  const distanceToPoiPercent = direction === "LONG"
    ? ((first.price - poi.top) / poi.top) * 100
    : ((poi.bottom - first.price) / poi.bottom) * 100;
  return { price: first.price, index: first.index, isEqualLows: false, distanceToPoiPercent };
}
