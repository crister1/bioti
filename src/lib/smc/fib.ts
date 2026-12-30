import type { Direction } from "./types";

/**
 * Canonical fib mapping of the dealing range:
 *   0 = swing LOW, 1 = swing HIGH.
 * >0.50 = PREMIUM (expensive — sellers' zone)
 * <0.50 = DISCOUNT (cheap — buyers' zone)
 */
/** Shared normalized Fibonacci coordinate: 0 = range low, 1 = range high.
 * Intentionally unbounded so consumers can distinguish price beyond either endpoint.
 */
export function fibRatio(price: number, swingHigh: number, swingLow: number): number {
  const range = swingHigh - swingLow;
  if (!Number.isFinite(price) || !Number.isFinite(range) || range === 0) return 0.5;
  return (price - swingLow) / range;
}

/** Clamped Fibonacci coordinate for premium/discount zone classification. */
export function fibLevel(price: number, swingHigh: number, swingLow: number): number {
  return Math.min(1, Math.max(0, fibRatio(price, swingHigh, swingLow)));
}

export type FibZone = "PREMIUM" | "DISCOUNT" | "EQUILIBRIUM";

export function fibZone(level: number): FibZone {
  if (level > 0.5) return "PREMIUM";
  if (level < 0.5) return "DISCOUNT";
  return "EQUILIBRIUM";
}

/**
 * Bias-aware premium/discount gate — identical in strict and frequency mode.
 * LONG  bias => entry must sit in DISCOUNT  (fib < 0.50)
 * SHORT bias => entry must sit in PREMIUM   (fib > 0.50)
 */
export function validFibEntry(price: number, swingHigh: number, swingLow: number, direction: Direction): boolean {
  // Use the UNCLAMPED coordinate for qualification. fibLevel() intentionally clamps
  // for display, which otherwise lets prices beyond either dealing-range boundary
  // masquerade as valid discount/premium entries.
  if (!Number.isFinite(price) || !Number.isFinite(swingHigh) || !Number.isFinite(swingLow) || !(swingHigh > swingLow)) {
    return false;
  }
  const ratio = fibRatio(price, swingHigh, swingLow);
  return ratio >= 0 && ratio <= 1 &&
    (direction === "LONG" ? ratio < 0.5 : ratio > 0.5);
}

/** Back-compat alias: retracement depth into the correct zone (0 = at equilibrium boundary). */
export function fibRetracement(price: number, swingHigh: number, swingLow: number, direction: Direction): number {
  const lvl = fibLevel(price, swingHigh, swingLow);
  return direction === "LONG" ? 1 - lvl : lvl;
}