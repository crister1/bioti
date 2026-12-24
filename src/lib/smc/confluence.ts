import type { Candle, ConfluenceModule, Direction } from "./types";

export const CONFLUENCE_THRESHOLD = 60;
export const CORE_SMC_THRESHOLD = 60;

export interface ConfluenceInput {
  coreSMCValid: boolean;
  sdVolumeBacked: boolean;
  crtVelocity: boolean;
  breakoutRetest: boolean;
  horizontalSR: boolean;
}

/**
 * The Core SMC engine is the hard authorization gate.
 * The four independent confluence modules add evidence and diagnostics only;
 * they cannot create a trade when Core SMC fails or veto a valid Core SMC setup.
 */
export function scoreConfluence(params: ConfluenceInput): {
  modules: ConfluenceModule[];
  total: number;
  triggered: boolean;
  threshold: number;
} {
  const modules: ConfluenceModule[] = [
    { key: "CORE_SMC", label: "Core Institutional SMC", max: 60, passed: params.coreSMCValid, points: params.coreSMCValid ? 60 : 0, detail: params.coreSMCValid ? "Mandatory institutional state machine passed" : "Core SMC authorization failed" },
    { key: "SUPPLY_DEMAND", label: "Volume-Backed S&D Wick Zone", max: 10, passed: params.sdVolumeBacked, points: params.sdVolumeBacked ? 10 : 0, detail: params.sdVolumeBacked ? "Rejection wick + relative volume + displacement confirmed" : "No qualified volume-backed rejection zone" },
    { key: "CRT", label: "CRT Volatility Recovery", max: 10, passed: params.crtVelocity, points: params.crtVelocity ? 10 : 0, detail: params.crtVelocity ? "Range sweep recovered through candle equilibrium" : "No confirmed CRT range recovery" },
    { key: "BREAKOUT_RETEST", label: "Structural Breakout & Retest", max: 10, passed: params.breakoutRetest, points: params.breakoutRetest ? 10 : 0, detail: params.breakoutRetest ? "Body-close breakout held on retest" : "No confirmed structural retest" },
    { key: "HORIZONTAL_SR", label: "Macro Horizontal S&R", max: 10, passed: params.horizontalSR, points: params.horizontalSR ? 10 : 0, detail: params.horizontalSR ? "Two distinct OHLC touches or protected-level validation" : "No confirmed macro horizontal level" },
  ];
  return {
    modules,
    total: modules.reduce((sum, module) => sum + module.points, 0),
    // Confluences are independent advisory checks. Only Core SMC authorizes.
    triggered: params.coreSMCValid,
    threshold: CONFLUENCE_THRESHOLD,
  };
}

function candleRange(candle: Candle): number {
  return Math.max(0, candle.high - candle.low);
}

function median(values: number[]): number {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * CRT: a completed candle sweeps a preceding candle's range boundary, then
 * closes back through that candle's midpoint with directional body recovery.
 * Its range must also exceed the median range of the preceding five candles.
 */
export function detectCRT(candles: Candle[], direction: Direction): boolean {
  if (candles.length < 7) return false;
  const i = candles.length - 1;
  const current = candles[i];
  const reference = candles[i - 1];
  const baselineRange = median(candles.slice(i - 6, i - 1).map(candleRange));
  if (!(baselineRange > 0) || candleRange(current) <= baselineRange) return false;
  const midpoint = (reference.high + reference.low) / 2;
  return direction === "LONG"
    ? current.low < reference.low && current.close > midpoint && current.close > current.open
    : current.high > reference.high && current.close < midpoint && current.close < current.open;
}

/** CRT recovery must occur after the POI interaction and within the supplied window. */
export function hasPostTapCRTRecovery(
  candles: Candle[],
  direction: Direction,
  tapIndex: number,
  windowSize = 8,
): boolean {
  if (tapIndex < 0 || tapIndex >= candles.length) return false;
  const end = Math.min(candles.length, tapIndex + 1 + Math.max(1, windowSize));
  for (let i = tapIndex + 1; i < end; i++) {
    const current = candles[i];
    const reference = candles[i - 1];
    const rangeStart = Math.max(0, i - 5);
    const history = candles.slice(rangeStart, i);
    if (history.length < 3) continue;
    const baselineRange = median(history.map(candleRange));
    if (!(baselineRange > 0) || candleRange(current) <= baselineRange) continue;
    const midpoint = (reference.high + reference.low) / 2;
    const recovered = direction === "LONG"
      ? current.low < reference.low && current.close > midpoint && current.close > current.open
      : current.high > reference.high && current.close < midpoint && current.close < current.open;
    if (recovered) return true;
  }
  return false;
}

/**
 * Volume-backed S&D qualification: a completed origin candle has a dominant
 * rejection wick, closes in the directional 30% of its range, has relative
 * relative volume expansion versus the median of the preceding 20 candles, and is followed by
 * directional displacement through its opposite boundary.
 */
export function isVolumeBackedSupplyDemandWick(
  candles: Candle[],
  index: number,
  direction: Direction,
  volumeMultiplier = 1.5,
): boolean {
  if (index < 20 || index + 1 >= candles.length) return false;
  const origin = candles[index];
  const range = candleRange(origin);
  if (!(range > 0)) return false;
  const body = Math.abs(origin.close - origin.open);
  const upperWick = origin.high - Math.max(origin.open, origin.close);
  const lowerWick = Math.min(origin.open, origin.close) - origin.low;
  const rejectionWick = direction === "LONG" ? lowerWick : upperWick;
  const closeLocation = direction === "LONG"
    ? (origin.close - origin.low) / range
    : (origin.high - origin.close) / range;
  const baselineVolume = median(candles.slice(index - 20, index).map((c) => Math.max(0, c.volume)));
  if (!(baselineVolume > 0) || origin.volume < baselineVolume * Math.max(1, volumeMultiplier)) return false;
  if (rejectionWick < Math.max(body, range * 0.4) || closeLocation < 0.7) return false;
  const displacementEnd = Math.min(candles.length, index + 4);
  return candles.slice(index + 1, displacementEnd).some((c) =>
    direction === "LONG" ? c.close > origin.high : c.close < origin.low);
}

/**
 * Structural breakout & retest: a confirmed candle body closes beyond a level;
 * a later candle trades back to the level within a caller-supplied absolute
 * price tolerance and closes on the breakout side.
 */
export function hasStructuralBreakoutRetest(
  candles: Candle[],
  direction: Direction,
  level: number,
  afterIndex = 0,
  tolerance = 0,
): boolean {
  if (!Number.isFinite(level) || tolerance < 0) return false;
  for (let breakout = Math.max(0, afterIndex); breakout < candles.length - 1; breakout++) {
    const b = candles[breakout];
    const broke = direction === "LONG" ? b.close > level : b.close < level;
    if (!broke) continue;
    for (let retest = breakout + 1; retest < candles.length; retest++) {
      const c = candles[retest];
      const touched = direction === "LONG"
        ? c.low <= level + tolerance && c.low >= level - tolerance
        : c.high >= level - tolerance && c.high <= level + tolerance;
      const held = direction === "LONG" ? c.close > level : c.close < level;
      if (touched && held) return true;
    }
  }
  return false;
}

/**
 * Macro S&R is price-only: count distinct rejection episodes around a supplied
 * structural level. The tolerance is an absolute price amount, never ATR-derived.
 */
export function hasHorizontalSR(
  candles: Candle[],
  levels: number[],
  protectedLevel: number | undefined,
  tolerance: number,
): boolean {
  if (!(tolerance >= 0) || !Number.isFinite(tolerance)) return false;
  const validLevels = levels.filter((level) => Number.isFinite(level) && level > 0);
  if (protectedLevel != null && Number.isFinite(protectedLevel) &&
      validLevels.some((level) => Math.abs(level - protectedLevel) <= tolerance)) return true;
  return validLevels.some((level) => {
    let touches = 0;
    let lastTouch = -Infinity;
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      const touched = c.high >= level - tolerance && c.low <= level + tolerance;
      if (touched && i - lastTouch >= 2) {
        touches++;
        lastTouch = i;
      }
      if (touches >= 2) return true;
    }
    return false;
  });
}
