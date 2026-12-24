import type { BiasDirection, Direction } from "./types";

export interface TimeframeAlignmentOptions {
  direction: Direction;
  directionalMandate: boolean;
  htfBias: BiasDirection;
  mtfBias: BiasDirection;
  requireHtfAlignment?: boolean;
  requireMtfAlignment?: boolean;
}

/** A directional structure is always required; HTF and MTF agreement are independent optional filters. */
export function passesTimeframeAlignment(options: TimeframeAlignmentOptions): boolean {
  if (!options.directionalMandate) return false;
  if (options.requireHtfAlignment === true && options.htfBias !== options.direction) return false;
  if (options.requireMtfAlignment === true && options.mtfBias !== options.direction) return false;
  return true;
}
