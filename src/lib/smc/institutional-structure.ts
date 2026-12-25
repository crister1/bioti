/**
 * Shared structural primitives for the active institutional V2 pipeline.
 * These validate raid/reclaim/BOS chronology; V2 remains the trade-authorization authority.
 */
import type { Candle, Direction } from "./types";

/** Price-scaled pip: EURUSD 1.08 → 0.0001, USDJPY 150 → 0.01, XAU 2400 → 0.1, BTC 60k → 1. */
export function pipSize(price: number): number {
  if (!(price > 0) || !Number.isFinite(price)) return 0.0001;
  return Math.pow(10, Math.floor(Math.log10(price)) - 4);
}

/** IDM sweep = wick strictly beyond the pivot by at least 0.1 pip. Equal-level touches fail. */
export function idmSwept(pivot: number, wickExtreme: number, direction: Direction, pip: number): boolean {
  const tol = 0.1 * pip;
  const epsilon = Number.EPSILON * Math.max(1, Math.abs(pivot), Math.abs(wickExtreme), tol) * 4;
  // LONG setups sweep an IDM low (wick below); SHORT setups sweep an IDM high (wick above).
  return direction === "LONG"
    ? pivot - wickExtreme >= tol - epsilon
    : wickExtreme - pivot >= tol - epsilon;
}

// ---------------------------------------------------------------------------------------
// Protected High / Protected Low validation
// ---------------------------------------------------------------------------------------

export type StructuralTag = "PROTECTED_LOW" | "PROTECTED_HIGH" | "ENGINEERED_LIQUIDITY";
export interface StructuralLevel {
  price: number;
  index: number;
  ts: number;
  /** Timestamp of the confirming body-close BOS (not the pivot timestamp). */
  bosTs?: number;
  side: "LOW" | "HIGH";
  tag: StructuralTag;
  /** Every non-protected swing is an IDM target usable by Setup 1. */
  idmTarget: boolean;
}

export interface ProtectedLevels {
  protectedLow?: StructuralLevel;
  protectedHigh?: StructuralLevel;
  engineered: StructuralLevel[];
}

/**
 * Find BOS only after the sweep has been reclaimed. The candidate origin must
 * remain intact until the body-close break; a close through it first cancels
 * this structural sequence.
 */
export function findProtectedBosIndex(
  candles: Candle[],
  side: "LOW" | "HIGH",
  originIndex: number,
  originPrice: number,
  bosLevel: number,
  rejectionIndex: number,
  tolerance: number,
): number {
  for (let i = Math.max(originIndex + 1, rejectionIndex + 1); i < candles.length; i++) {
    const candle = candles[i];
    const close = candle.close;
    // Protected-origin invalidation is a body close through the origin itself.
    // Do not let the sweep/BOS distance tolerance create a grace zone after the close.
    const originInvalidated = side === "LOW"
      ? close < originPrice
      : close > originPrice;
    if (originInvalidated) return -1;
    // BOS must be a directional body close AND hold beyond the broken swing
    // on the following closed candle. A one-candle wick/spike is not structure.
    const directionalBody = side === "LOW" ? close > candle.open : close < candle.open;
    const brokeStructure = side === "LOW"
      ? close > bosLevel + tolerance
      : close < bosLevel - tolerance;
    const followThrough = candles[i + 1] != null && (side === "LOW"
      ? candles[i + 1].close > bosLevel + tolerance
      : candles[i + 1].close < bosLevel - tolerance);
    if (directionalBody && brokeStructure && followThrough) return i;
  }
  return -1;
}

/**
 * Find the first reclaim after a candidate raid, but cancel if the candidate
 * origin is body-close invalidated before that reclaim. This keeps the raid,
 * rejection and later BOS in one valid structural sequence.
 */
export function findProtectedRejectionIndex(
  candles: Candle[],
  side: "LOW" | "HIGH",
  originIndex: number,
  originPrice: number,
  poolPrice: number,
  tolerance: number,
  maxBars: number,
): number {
  // The origin candle establishes the raid; only subsequent candles may
  // provide the reclaim. Counting the origin itself can accept a reclaim
  // before checking whether the next candle invalidates the candidate.
  const start = Math.max(0, originIndex + 1);
  const end = Math.min(candles.length, originIndex + maxBars + 1);
  for (let i = start; i < end; i++) {
    const close = candles[i].close;
    // Protected-origin invalidation is a body close through the origin itself.
    // Do not let the sweep/BOS distance tolerance create a grace zone after the close.
    const originInvalidated = side === "LOW"
      ? close < originPrice
      : close > originPrice;
    if (originInvalidated) return -1;
    const reclaimed = side === "LOW" ? close > poolPrice : close < poolPrice;
    if (reclaimed) return i;
  }
  return -1;
}

/** A valid liquidity raid must extend beyond the pool by at least the configured tolerance. */
export function sweepsLiquidityPool(
  side: "LOW" | "HIGH",
  wickExtreme: number,
  poolPrice: number,
  tolerance: number,
): boolean {
  if (
    !Number.isFinite(wickExtreme) ||
    !Number.isFinite(poolPrice) ||
    !Number.isFinite(tolerance) ||
    tolerance < 0
  ) return false;
  const scale = Math.max(1, Math.abs(wickExtreme), Math.abs(poolPrice), tolerance);
  const epsilon = Number.EPSILON * scale * 4;
  return side === "LOW"
    ? poolPrice - wickExtreme >= tolerance - epsilon
    : wickExtreme - poolPrice >= tolerance - epsilon;
}

/** Check whether a pool was already swept between its formation and a later candidate. */
export function wasPoolAlreadySwept(
  side: "LOW" | "HIGH",
  poolPrice: number,
  laterMinimum: number,
  laterMaximum: number,
  tolerance: number,
): boolean {
  if (
    !Number.isFinite(poolPrice) ||
    !Number.isFinite(laterMinimum) ||
    !Number.isFinite(laterMaximum) ||
    !Number.isFinite(tolerance) ||
    tolerance < 0
  ) return false;

  // Price subtraction can land a few ULPs below an exact decimal boundary
  // (for example 100 - 99.9). Preserve the inclusive ≥ tolerance rule.
  const scale = Math.max(1, Math.abs(poolPrice), Math.abs(laterMinimum), Math.abs(laterMaximum), tolerance);
  const epsilon = Number.EPSILON * scale * 4;
  return side === "LOW"
    ? poolPrice - laterMinimum >= tolerance - epsilon
    : laterMaximum - poolPrice >= tolerance - epsilon;
}

/**
 * Track A (LOW) / Track B (HIGH):
 *  1. Multi-point liquidity hunt: the swing's wick sweeps ANY un-swept prior structural/engineered
 *     pool on the same side by ≥0.1 pip, and a body closes back inside the swept level within
 *     REJECT_BARS (wick-only breach / immediate rejection).
 *  2. Entry origin: the swing's wick tip.
 *  3. Displacement: a later candle BODY CLOSE beyond the nearest prior opposite swing (BOS),
 *     before the origin is violated.
 *  4. Only a candidate that was both swept and followed by BOS can become PROTECTED_*.
 *     If the latest protected level is closed through, retain the previous intact swept+BOS
 *     candidate. An unswept BOS origin is never promoted to a protected level.
 */
