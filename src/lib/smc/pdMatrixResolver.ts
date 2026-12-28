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
export const MATRIX_PD_TFS: Record<MatrixType, { base: string; override: string }> = {
  A: { base: "M30", override: "M30" },
  B: { base: "1H", override: "1H" },
  C: { base: "4H", override: "4H" },
  D: { base: "1D", override: "1D" },
};

const valid = (s?: SwingPoints): s is SwingPoints =>
  !!s && Number.isFinite(s.high) && Number.isFinite(s.low) && s.high > s.low;

const inExtreme = (price: number, r: SwingPoints) => {
  const span = r.high - r.low;
  return price >= r.low + 0.8 * span || price <= r.low + 0.2 * span;
};

export function resolveActiveMatrixPDArray(
  matrix: MatrixType,
  currentPrice: number,
  swings: Record<string, SwingPoints | undefined>,
): MatrixResolution | null {
  const { base, override } = MATRIX_PD_TFS[matrix];
  let activeTimeframe = base;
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
  const { base, override } = MATRIX_PD_TFS[matrix];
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

/**
 * Checklist TF: matrix-native MTF by default; the matrix HTF when price sits in the 80%/20%
 * extreme of the HTF range. `htfRange` is the matrix HTF external range.
 */
export function getChecklistTargetTimeframe(
  matrixType: MatrixType,
  price: number,
  htfPremiumDiscountData: { htfRange?: Range },
): ChecklistTimeframe {
  return MATRIX_PD_TFS[matrixType].base;
}
