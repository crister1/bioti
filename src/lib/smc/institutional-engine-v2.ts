import type { Candle, Direction } from "./types";

export interface InstitutionalSMCConfig {
  pivotLookback: number;
  minRiskReward: number;
  /** Fractional floor buffer on the external-sweep wick (e.g. 0.0003 = 3 bps). */
  slBufferPercent: number;
  /**
   * Preferred absolute stop buffer (typically ATR-scaled by the analysis adapter).
   * When set, the engine uses max(percent × |wick|, absolute).
   */
  slBufferAbsolute?: number;
  enforceKillzones: boolean;
  /** Duration of the execution candle; UTC session checks use its close timestamp. */
  candleDurationMs: number;
  structureCandleDurationMs: number;
}
