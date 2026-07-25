import type { Direction, Mode } from "./types";

export function fibRetracement(price: number, swingHigh: number, swingLow: number, direction: Direction): number {
  const range = swingHigh - swingLow;
  if (!range) return 0;
  if (direction === "LONG") return (swingHigh - price) / range;
  return (price - swingLow) / range;
}

export function validFibEntry(price: number, swingHigh: number, swingLow: number, direction: Direction, _mode: Mode): boolean {
  return fibRetracement(price, swingHigh, swingLow, direction) >= 0.5;
}