import type { Direction } from "./types";

/**
 * Canonical fib mapping of the dealing range:
 *   0 = swing LOW, 1 = swing HIGH.
 * >0.50 = PREMIUM (expensive — sellers' zone)
 * <0.50 = DISCOUNT (cheap — buyers' zone)
 */
export function fibLevel(price: number, swingHigh: number, swingLow: number): number {
  const range = swingHigh - swingLow;
  if (!range || !Number.isFinite(range)) return 0.5;
  // Clamp floating-point noise (e.g. -1e-16 at the exact range low) into [0, 1]
  return Math.min(1, Math.max(0, (price - swingLow) / range));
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
  const lvl = fibLevel(price, swingHigh, swingLow);
  return direction === "LONG" ? lvl < 0.5 : lvl > 0.5;
}

/** Back-compat alias: retracement depth into the correct zone (0 = at equilibrium boundary). */
export function fibRetracement(price: number, swingHigh: number, swingLow: number, direction: Direction): number {
  const lvl = fibLevel(price, swingHigh, swingLow);
  return direction === "LONG" ? 1 - lvl : lvl;
}