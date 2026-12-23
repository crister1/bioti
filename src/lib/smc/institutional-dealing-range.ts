import { Candle, Direction } from "./types";
import { pipSize } from "./institutional";
import { findSwings } from "./liquidity";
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
  if (
    !Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(currentPrice) ||
    high <= 0 || low <= 0 || currentPrice <= 0 || high <= low ||
    currentPrice < low || currentPrice > high
  ) {
    throw new DealingRangeUnavailableError();
  }
  const range = high - low;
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
  const unavailable: InducementState = {
    hasInducement: false, level: 0, swept: false, isRetailTrap: true,
  };
  if (
    candles.length < 10 || !Number.isFinite(poiLevel) || poiLevel <= 0 ||
    candles.some((c) => !Number.isFinite(c.high) || !Number.isFinite(c.low) || c.high < c.low)
  ) return unavailable;

  const recent = candles.slice(-25);
  let idmLevel: number | undefined;
  let idmIndex = -1;

  // Bind the bridge to the first valid internal pivot and only accept a later
  // wick that clears it by the instrument-scaled 0.1-pip tolerance.
  if (direction === "LONG") {
    for (let i = 1; i < recent.length - 1; i++) {
      if (recent[i].low < recent[i - 1].low && recent[i].low < recent[i + 1].low &&
          recent[i].low > poiLevel) {
        idmLevel = recent[i].low;
        idmIndex = i;
        break;
      }
    }
  } else {
    for (let i = 1; i < recent.length - 1; i++) {
      if (recent[i].high > recent[i - 1].high && recent[i].high > recent[i + 1].high &&
          recent[i].high < poiLevel) {
        idmLevel = recent[i].high;
        idmIndex = i;
        break;
      }
    }
  }

  if (idmLevel == null) return unavailable;
  const tolerance = 0.1 * pipSize(idmLevel);
  const swept = recent.slice(idmIndex + 1).some((c) =>
    direction === "LONG"
      ? idmLevel! - c.low >= tolerance
      : c.high - idmLevel! >= tolerance
  );
  return { hasInducement: true, level: idmLevel, swept, isRetailTrap: !swept };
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
  source: "protected structural range" | "macro dealing range" | "observed candle range" | "continuation re-entry range";
}

export interface ContinuationReentryDealingRangeBounds extends DealingRangeBounds {
  source: "continuation re-entry range";
  startIndex: number;
  startTs: number;
  latestBosIndex: number;
  latestBosTs: number;
}

/**
 * Resolve the full external top-to-bottom PD range around the directional
 * protected HTF raid. LONG anchors the bottom to a protected LL; SHORT anchors
 * the top to a protected HH. The opposite edge remains the external HTF extreme.
 */
export function resolveProtectedExternalDealingRangeBounds(
  direction: Direction,
  currentPrice: number,
  protectedLevel: { price: number } | undefined,
  externalHigh: number,
  externalLow: number,
): DealingRangeBounds | null {
  if (!protectedLevel || !Number.isFinite(protectedLevel.price) ||
      !Number.isFinite(currentPrice) || currentPrice <= 0 ||
      !Number.isFinite(externalHigh) || !Number.isFinite(externalLow)) return null;
  const high = direction === "LONG" ? externalHigh : protectedLevel.price;
  const low = direction === "LONG" ? protectedLevel.price : externalLow;
  if (!(high > low) || low <= 0 || currentPrice < low || currentPrice > high) return null;
  return { high, low, source: "protected structural range" };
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
    protectedHigh.price > protectedLow.price && protectedLow.price > 0 &&
    Number.isInteger(protectedHigh.index) && Number.isInteger(protectedLow.index) &&
    protectedHigh.index >= 0 && protectedLow.index >= 0 &&
    Number.isFinite(protectedHigh.ts) && Number.isFinite(protectedLow.ts) &&
    protectedHigh.ts > 0 && protectedLow.ts > 0 &&
    (direction === "LONG"
      ? protectedLow.index < protectedHigh.index && protectedLow.ts < protectedHigh.ts
      : protectedHigh.index < protectedLow.index && protectedHigh.ts < protectedLow.ts) &&
    Number.isFinite(currentPrice) && currentPrice > 0 &&
    currentPrice >= protectedLow.price && currentPrice <= protectedHigh.price;
  if (validPair) {
    return { high: protectedHigh!.price, low: protectedLow!.price, source: "protected structural range" };
  }
  if (Number.isFinite(macroHigh) && Number.isFinite(macroLow) &&
      macroHigh > macroLow && macroLow > 0 && Number.isFinite(currentPrice) &&
      currentPrice > 0 && currentPrice >= macroLow && currentPrice <= macroHigh) {
    return { high: macroHigh, low: macroLow, source: "macro dealing range" };
  }
  return null;
}


/**
 * Resolve the independent Trade 2 re-entry dealing range.
 *
 * A directional BOS is a first body-close cross of the latest confirmed
 * opposing swing (two right-hand candles are required to confirm that swing).
 * Once two successive directional BOS events exist, the newer continuation
 * leg begins at the preceding BOS. Its range is the actual high/low of every
 * observed candle from that BOS through the current candle, including the
 * intervening retracement. No price bounds are synthesized.
 */
export function resolveContinuationReentryDealingRangeBounds(
  candles: Candle[],
  direction: Direction,
): ContinuationReentryDealingRangeBounds | null {
  if (candles.length < 10) return null;
  if (candles.some((c) =>
    !Number.isFinite(c.high) || !Number.isFinite(c.low) ||
    !Number.isFinite(c.close) || c.high <= 0 || c.low <= 0 ||
    c.high < c.low || c.close <= 0
  )) return null;

  const { highs, lows } = findSwings(candles);
  const pivots = direction === "LONG" ? highs : lows;
  if (pivots.length < 2) return null;

  const tolerance = 0.1 * pipSize(candles[candles.length - 1].close);
  const bosIndices: number[] = [];
  let pivotCursor = 0;
  let activePivotIndex = -1;
  let activePivotPrice: number | undefined;

  // A pivot at p becomes knowable only after p+2. Never use an unconfirmed
  // right-edge pivot to authorize a historical BOS.
  for (let i = 4; i < candles.length; i++) {
    while (pivotCursor < pivots.length && pivots[pivotCursor] + 2 <= i) {
      activePivotIndex = pivots[pivotCursor];
      activePivotPrice = direction === "LONG"
        ? candles[activePivotIndex].high
        : candles[activePivotIndex].low;
      pivotCursor++;
    }
    if (activePivotPrice == null || activePivotIndex < 0 || i <= activePivotIndex + 2) continue;

    const previousClose = candles[i - 1].close;
    const close = candles[i].close;
    const crossed = direction === "LONG"
      ? previousClose <= activePivotPrice + tolerance && close > activePivotPrice + tolerance
      : previousClose >= activePivotPrice - tolerance && close < activePivotPrice - tolerance;
    if (crossed) bosIndices.push(i);
  }

  if (bosIndices.length < 2) return null;
  const legStart = bosIndices[bosIndices.length - 2];
  const latestBosIndex = bosIndices[bosIndices.length - 1];
  const leg = candles.slice(legStart);
  if (leg.length < 3) return null;

  const high = Math.max(...leg.map((c) => c.high));
  const low = Math.min(...leg.map((c) => c.low));
  const currentPrice = candles[candles.length - 1].close;
  if (!(high > low) || currentPrice < low || currentPrice > high) return null;

  return {
    high,
    low,
    source: "continuation re-entry range",
    startIndex: legStart,
    startTs: candles[legStart].ts,
    latestBosIndex,
    latestBosTs: candles[latestBosIndex].ts,
  };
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
