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
  const lvl = fibLevel(price, swingHigh, swingLow);
  return direction === "LONG" ? lvl < 0.5 : lvl > 0.5;
}

/**
 * The execution OB mean must be deeper into the directional PD zone than the
 * originating POI midpoint: LONG entry Fib > POI Fib; SHORT entry Fib < POI Fib.
 * Both coordinates are measured against the same canonical HTF dealing range.
 */
export function validEntryFibRelativeToPoi(
  entryPrice: number,
  poiMidpoint: number,
  swingHigh: number,
  swingLow: number,
  direction: Direction,
): boolean {
  if (![entryPrice, poiMidpoint, swingHigh, swingLow].every(Number.isFinite) || swingHigh <= swingLow) return false;
  const entryFib = fibRatio(entryPrice, swingHigh, swingLow);
  const poiFib = fibRatio(poiMidpoint, swingHigh, swingLow);
  return direction === "LONG" ? entryFib > poiFib : entryFib < poiFib;
}

/** Back-compat alias: retracement depth into the correct zone (0 = at equilibrium boundary). */
export function fibRetracement(price: number, swingHigh: number, swingLow: number, direction: Direction): number {
  const lvl = fibLevel(price, swingHigh, swingLow);
  return direction === "LONG" ? 1 - lvl : lvl;
}