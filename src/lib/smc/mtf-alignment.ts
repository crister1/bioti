import type { BiasDirection, Direction } from "./types";

/** Directional structure remains mandatory; MTF agreement is an optional additional filter. */
export function passesMtfAlignment(
  direction: Direction,
  mtfBias: BiasDirection,
  directionalMandate: boolean,
  requireMtfAlignment = false,
): boolean {
  if (!directionalMandate) return false;
  return !requireMtfAlignment || mtfBias === direction;
}
