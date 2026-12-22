import type { Candle, Direction } from "./types";

export interface SupplyDemandZone {
  id: string;
  direction: Direction;
  kind: "SUPPLY" | "DEMAND";
  high: number;
  low: number;
  mid: number;
  startIndex: number;
  endIndex: number;
  ts: number;
  displacementIndex: number;
  brokenLevel: number;
  tapped: boolean;
  firstTapIndex?: number;
  invalidated: boolean;
  invalidationIndex?: number;
}

/**
 * Detect independent supply/demand bases immediately before a confirmed
 * body-close break of a 2-bar confirmed swing. A base contains 2-3 consecutive
 * candles whose ranges share a common overlap. Its published boundaries retain
 * the complete wick-to-wick range of every base candle.
 */
export function detectSupplyDemandZones(
  candles: Candle[],
  direction: Direction,
  swingLookback = 2,
  maxBaseCandles = 3,
): SupplyDemandZone[] {
  const k = Math.max(1, Math.floor(swingLookback));
  const maxBase = Math.max(2, Math.min(3, Math.floor(maxBaseCandles)));
  const n = candles.length;
  if (n < 2 * k + 3) return [];

  const pivotHighs: number[] = [];
  const pivotLows: number[] = [];
  for (let i = k; i < n - k; i++) {
    let isHigh = true;
    let isLow = true;
    for (let j = i - k; j <= i + k; j++) {
      if (j === i) continue;
      if (candles[j].high >= candles[i].high) isHigh = false;
      if (candles[j].low <= candles[i].low) isLow = false;
      if (!isHigh && !isLow) break;
    }
    if (isHigh) pivotHighs.push(i);
    if (isLow) pivotLows.push(i);
  }

  const zones: SupplyDemandZone[] = [];
  const seen = new Set<string>();
  let highCursor = 0;
  let lowCursor = 0;
  let lastHigh = Number.NaN;
  let lastLow = Number.NaN;

  for (let d = 0; d < n; d++) {
    while (highCursor < pivotHighs.length && pivotHighs[highCursor] + k <= d) {
      lastHigh = candles[pivotHighs[highCursor++]].high;
    }
    while (lowCursor < pivotLows.length && pivotLows[lowCursor] + k <= d) {
      lastLow = candles[pivotLows[lowCursor++]].low;
    }

    const level = direction === "LONG" ? lastHigh : lastLow;
    if (!Number.isFinite(level)) continue;
    const previousClose = candles[d - 1]?.close;
    const broke = direction === "LONG"
      ? candles[d].close > level && previousClose <= level
      : candles[d].close < level && previousClose >= level;
    if (!broke || d < 2) continue;

    // Build the final 2-3 candle base backwards, requiring a shared overlap.
    let start = d - 1;
    let overlapHigh = candles[start].high;
    let overlapLow = candles[start].low;
    while (start > 0 && d - start < maxBase) {
      const previous = candles[start - 1];
      const nextHigh = Math.min(overlapHigh, previous.high);
      const nextLow = Math.max(overlapLow, previous.low);
      if (nextLow > nextHigh) break;
      start--;
      overlapHigh = nextHigh;
      overlapLow = nextLow;
    }
    if (d - start < 2) continue;

    const key = `${direction}_${start}_${d}`;
    if (seen.has(key)) continue;
    seen.add(key);

    let zoneHigh = -Infinity;
    let zoneLow = Infinity;
    for (let i = start; i < d; i++) {
      zoneHigh = Math.max(zoneHigh, candles[i].high);
      zoneLow = Math.min(zoneLow, candles[i].low);
    }

    let tapped = false;
    let firstTapIndex: number | undefined;
    let invalidated = false;
    let invalidationIndex: number | undefined;
    for (let i = d + 1; i < n; i++) {
      const candle = candles[i];
      if (!tapped && candle.low <= zoneHigh && candle.high >= zoneLow) {
        tapped = true;
        firstTapIndex = i;
      }
      if (direction === "LONG" ? candle.close < zoneLow : candle.close > zoneHigh) {
        invalidated = true;
        invalidationIndex = i;
        break;
      }
    }

    zones.push({
      id: `SD_${direction}_${candles[start].ts}_${candles[d].ts}`,
      direction,
      kind: direction === "LONG" ? "DEMAND" : "SUPPLY",
      high: zoneHigh,
      low: zoneLow,
      mid: (zoneHigh + zoneLow) / 2,
      startIndex: start,
      endIndex: d - 1,
      ts: candles[start].ts,
      displacementIndex: d,
      brokenLevel: level,
      tapped,
      firstTapIndex,
      invalidated,
      invalidationIndex,
    });
  }

  return zones;
}
