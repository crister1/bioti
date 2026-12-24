import { Candle, Direction, Timeframe } from "./types";

export type ExecutionModelType = "CHOCH_BODY" | "ENGULFING" | "CHOCH_FVG" | "SCOB" | "UNICORN" | "IFVG" | "NONE";
export type TrapType = "NO_SWEEP" | "WICK_BREAK_ONLY" | "PREMATURE_CHOTCH" | "FAKE_SCOB" | "NONE";

export interface InstitutionalOB {
  id: string;
  direction: Direction;
  candle: Candle;
  high: number;
  low: number;
  open: number;
  close: number;
  midpoint: number;
  hasSweep: boolean;
  sweepPrice: number;
  fvg: {
    top: number;
    bottom: number;
    midpoint: number;
  };
  bosCandleIndex: number;
  tapCount: number;
  isMitigated: boolean;
  isSpent: boolean; // Invalidated by source-timeframe close beyond boundary; execution consumption is separate
  isValid: boolean;
  invalidationReason?: string;
}

export interface BreakerBlock {
  id: string;
  direction: Direction;
  high: number;
  low: number;
  midpoint: number;
  originOB: InstitutionalOB;
  flippedAtTs: number;
  mitigated: boolean;
}

export interface InversionFVG {
  id: string;
  direction: Direction;
  high: number;
  low: number;
  midpoint: number;
  brokenAtTs: number;
  mitigated: boolean;
}

export interface UnicornZone {
  direction: Direction;
  high: number;
  low: number;
  breaker: BreakerBlock;
  fvg: { top: number; bottom: number };
}

export interface InducementState {
  hasInducement: boolean;
  level: number;
  swept: boolean;
  sweptTs?: number;
  isRetailTrap: boolean;
}

export interface DealingRangeState {
  high: number;
  low: number;
  equilibrium: number;
  oteLow: number;  // 61.8%
  oteSweet: number; // 70.5%
  oteHigh: number; // 78.6%
  currentZone: "PREMIUM" | "DISCOUNT" | "EQUILIBRIUM";
  inOTE: boolean;
}

export interface LTFConfirmationResult {
  triggered: boolean;
  model: ExecutionModelType;
  entryPrice: number;
  refinedStopLoss: number;
  structuralStopLoss: number;
  trapDetected: TrapType;
  detail: string;
        }
