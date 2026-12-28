// Headless dealing-range resolver. All matrix PD calculations use the matrix HTF.
import type { Candle } from "./types";
import { runPDArrayEngine, type PDEngineResult } from "./pdArrayEngine";

export type MatrixType = "A" | "B" | "C" | "D";
export interface SwingPoints { high: number; low: number }
export interface MatrixResolution {
  matrix: MatrixType;
  activeTimeframe: string;
  externalHigh: number;
  externalLow: number;
  equilibrium: number;
  isOverridden: boolean;
}

/** Matrix HTF is the sole source for PD arrays and dealing-range resolution. */
export const MATRIX_PD_TFS: Record<MatrixType, { base: string }> = {
  A: { base: "M30" },
  B: { base: "1H" },
  C: { base: "4H" },
  D: { base: "1D" },
};

const valid = (s?: SwingPoints): s is SwingPoints =>
  !!s && Number.isFinite(s.high) && Number.isFinite(s.low) && s.high > s.low;


export function resolveActiveMatrixPDArray(
  matrix: MatrixType,
  _currentPrice: number,
  swings: Record<string, SwingPoints | undefined>,
): MatrixResolution | null {
  const { base } = MATRIX_PD_TFS[matrix];
  const activeTimeframe = base;
  const isOverridden = false;
  const a = swings[base];
  if (!valid(a)) return null;
  return {
    matrix, activeTimeframe, externalHigh: a.high, externalLow: a.low,
    equilibrium: (a.high + a.low) / 2, isOverridden,
  };
}

/** Runs the PD engine exclusively on the matrix HTF candles and resolves the active anchor. */
export function resolveMatrixPD(
  matrix: MatrixType,
  currentPrice: number,
  tfCandles: Record<string, Candle[] | undefined>,
  resolvePD?: (source: Candle[], window: Candle[]) => PDEngineResult | null,
): { resolution: MatrixResolution; pd: PDEngineResult } | null {
  const results: Record<string, PDEngineResult | null> = {};
  const swings: Record<string, SwingPoints | undefined> = {};
  const { base } = MATRIX_PD_TFS[matrix];
  for (const tf of [base]) {
    const c = tfCandles[tf];
    if (!c || c.length < 30) continue;
    const r = resolvePD ? resolvePD(c, c) : runPDArrayEngine(c);
    results[tf] = r;
    if (r) swings[tf] = { high: r.state.highestHigh, low: r.state.lowestLow };
  }
  const resolution = resolveActiveMatrixPDArray(matrix, currentPrice, swings);
  const pd = resolution ? results[resolution.activeTimeframe] : null;
  return resolution && pd ? { resolution, pd } : null;
}

export interface Range { high: number; low: number }
export type ChecklistTimeframe = string;

/** The checklist reference timeframe is always the matrix HTF. */
export function getChecklistTargetTimeframe(
  matrixType: MatrixType,
  _price: number,
  _htfPremiumDiscountData: { htfRange?: Range },
): ChecklistTimeframe {
  return MATRIX_PD_TFS[matrixType].base;
}

export interface CanonicalDealingRange {
  protectedLevel: number;
  externalRange: number;
  direction: "LONG" | "SHORT";
  high: number;
  low: number;
  equilibrium: number;
}

/**
 * Resolve the one authoritative matrix-HTF dealing range from validated,
 * intact protected structure. LONG uses Protected Low → Protected High;
 * SHORT uses Protected Low → Protected High with Protected High as origin.
 * No candle-extreme or timeframe fallback is permitted when either level is absent.
 */
export function resolveCanonicalDealingRange(
  direction: "LONG" | "SHORT",
  protectedLow?: number | null,
  protectedHigh?: number | null,
): CanonicalDealingRange | null {
  if (protectedLow == null || protectedHigh == null ||
      !Number.isFinite(protectedLow) || !Number.isFinite(protectedHigh) ||
      protectedHigh <= protectedLow) return null;
  const protectedLevel = direction === "LONG" ? protectedLow : protectedHigh;
  const externalRange = direction === "LONG" ? protectedHigh : protectedLow;
  return {
    protectedLevel,
    externalRange,
    direction,
    high: protectedHigh,
    low: protectedLow,
    equilibrium: (protectedHigh + protectedLow) / 2,
  };
}
