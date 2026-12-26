// Headless dealing-range resolver for the Model 1 + Matrix D hierarchy.
// Default anchor = the matrix MTF external range; 80%/20% extreme of the matrix HTF range
// switches the anchor to the HTF (A → 15m, B → 1H, C → 4H, D → 1D).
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

/** Native MTF (default anchor) and HTF (80/20 override anchor) per matrix. */
export const MATRIX_PD_TFS: Record<MatrixType, { base: string; override: string }> = {
  A: { base: "M5", override: "M15" },
  B: { base: "M15", override: "1H" },
  C: { base: "1H", override: "4H" },
  D: { base: "4H", override: "1D" },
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
  let isOverridden = false;
  const o = swings[override];
  if (valid(o) && Number.isFinite(currentPrice) && inExtreme(currentPrice, o)) {
    activeTimeframe = override;
    isOverridden = true;
  }
  let a = swings[activeTimeframe];
  // Thin MTF history: fall back to the HTF range rather than dropping the dealing range.
  if (!valid(a) && valid(o)) { a = o; activeTimeframe = override; isOverridden = true; }
  if (!valid(a)) return null;
  return {
    matrix, activeTimeframe, externalHigh: a.high, externalLow: a.low,
    equilibrium: (a.high + a.low) / 2, isOverridden,
  };
}

/** Runs the PD engine on the matrix-native MTF/HTF candles and resolves the active anchor. */
export function resolveMatrixPD(
  matrix: MatrixType,
  currentPrice: number,
  tfCandles: Record<string, Candle[] | undefined>,
  resolvePD?: (source: Candle[], window: Candle[]) => PDEngineResult | null,
): { resolution: MatrixResolution; pd: PDEngineResult } | null {
  const results: Record<string, PDEngineResult | null> = {};
  const swings: Record<string, SwingPoints | undefined> = {};
  const { base, override } = MATRIX_PD_TFS[matrix];
  for (const tf of [base, override]) {
    const c = tfCandles[tf];
    if (!c || c.length < 30) continue;
    const r = resolvePD ? resolvePD(c, c.slice(-500)) : runPDArrayEngine(c.slice(-500));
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
  const { base, override } = MATRIX_PD_TFS[matrixType];
  const r = htfPremiumDiscountData.htfRange;
  if (!valid(r) || !Number.isFinite(price)) return base;
  return inExtreme(price, r) ? override : base;
}
