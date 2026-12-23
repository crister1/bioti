// Matrix-native premium/discount reference: the HTF is always authoritative.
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

/** Fixed HTF reference per supported matrix. */
export const MATRIX_PD_TFS: Record<MatrixType, { base: string; override: string }> = {
  A: { base: "M30", override: "M30" },
  B: { base: "1H", override: "1H" },
  C: { base: "4H", override: "4H" },
  D: { base: "1D", override: "1D" },
};

const valid = (s?: SwingPoints): s is SwingPoints =>
  !!s && Number.isFinite(s.high) && Number.isFinite(s.low) && s.high > s.low;

export function resolveActiveMatrixPDArray(
  matrix: MatrixType,
  _currentPrice: number,
  swings: Record<string, SwingPoints | undefined>,
): MatrixResolution | null {
  const activeTimeframe = MATRIX_PD_TFS[matrix].base;
  const range = swings[activeTimeframe];
  if (!valid(range)) return null;
  return {
    matrix, activeTimeframe, externalHigh: range.high, externalLow: range.low,
    equilibrium: (range.high + range.low) / 2, isOverridden: false,
  };
}

/** Runs the PD engine on the matrix HTF only. */
export function resolveMatrixPD(
  matrix: MatrixType,
  currentPrice: number,
  tfCandles: Record<string, Candle[] | undefined>,
  getCachedPD?: (timeframe: string, candles: Candle[]) => PDEngineResult | null,
): { resolution: MatrixResolution; pd: PDEngineResult } | null {
  const timeframe = MATRIX_PD_TFS[matrix].base;
  const candles = tfCandles[timeframe];
  if (!candles || candles.length === 0) return null;
  // Never truncate the matrix HTF history: the external range is derived from
  // every candle the provider supplied for this timeframe.
  const pd = getCachedPD ? getCachedPD(timeframe, candles) : runPDArrayEngine(candles);
  if (!pd) return null;
  const resolution = resolveActiveMatrixPDArray(matrix, currentPrice, {
    [timeframe]: { high: pd.state.highestHigh, low: pd.state.lowestLow },
  });
  return resolution ? { resolution, pd } : null;
}

export interface Range { high: number; low: number }
export type ChecklistTimeframe = string;

/** Checklist always uses the matrix HTF; price location never switches timeframes. */
export function getChecklistTargetTimeframe(matrixType: MatrixType): ChecklistTimeframe {
  return MATRIX_PD_TFS[matrixType].base;
}
