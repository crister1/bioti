// Headless MTF dealing-range resolver: 1H external range by default,
// 80%/20% extreme override to 4H (Matrix B) or 1D (Matrix C).
import type { Candle } from "./types";
import { runPDArrayEngine, type PDEngineResult } from "./pdArrayEngine";

export type MatrixType = "A" | "B" | "C";
export interface SwingPoints { high: number; low: number }
export interface MatrixResolution {
  matrix: MatrixType;
  activeTimeframe: string;
  externalHigh: number;
  externalLow: number;
  equilibrium: number;
  isOverridden: boolean;
}

const valid = (s?: SwingPoints): s is SwingPoints =>
  !!s && Number.isFinite(s.high) && Number.isFinite(s.low) && s.high > s.low;

export function resolveActiveMatrixPDArray(
  matrix: MatrixType,
  currentPrice: number,
  swings: Record<string, SwingPoints | undefined>,
): MatrixResolution | null {
  let activeTimeframe = "1H";
  let isOverridden = false;
  const overrideTf = matrix === "B" ? "4H" : matrix === "C" ? "1D" : null;
  const o = overrideTf ? swings[overrideTf] : undefined;
  if (overrideTf && valid(o) && Number.isFinite(currentPrice)) {
    const r = o.high - o.low;
    if (currentPrice >= o.low + 0.8 * r || currentPrice <= o.low + 0.2 * r) {
      activeTimeframe = overrideTf;
      isOverridden = true;
    }
  }
  const a = swings[activeTimeframe];
  if (!valid(a)) return null;
  return {
    matrix, activeTimeframe, externalHigh: a.high, externalLow: a.low,
    equilibrium: (a.high + a.low) / 2, isOverridden,
  };
}

/** Runs the PD engine on native 1H (+4H/1D) candles and resolves the active anchor. */
export function resolveMatrixPD(
  matrix: MatrixType,
  currentPrice: number,
  tfCandles: Record<string, Candle[] | undefined>,
): { resolution: MatrixResolution; pd: PDEngineResult } | null {
  const results: Record<string, PDEngineResult | null> = {};
  const swings: Record<string, SwingPoints | undefined> = {};
  for (const tf of ["1H", matrix === "B" ? "4H" : matrix === "C" ? "1D" : ""]) {
    const c = tf ? tfCandles[tf] : undefined;
    if (!c || c.length < 30) continue;
    const r = runPDArrayEngine(c.slice(-500));
    results[tf] = r;
    if (r) swings[tf] = { high: r.state.highestHigh, low: r.state.lowestLow };
  }
  const resolution = resolveActiveMatrixPDArray(matrix, currentPrice, swings);
  const pd = resolution ? results[resolution.activeTimeframe] : null;
  return resolution && pd ? { resolution, pd } : null;
}

export interface Range { high: number; low: number }
export type ChecklistTimeframe = "1H" | "4H" | "1D";

/** Checklist TF: 1H by default; Matrix B → 4H / Matrix C → 1D when price sits in the 80%/20% extreme of that HTF range. */
export function getChecklistTargetTimeframe(
  matrixType: MatrixType,
  price: number,
  htfPremiumDiscountData: { htf4hRange?: Range; htf1dRange?: Range },
): ChecklistTimeframe {
  const r = matrixType === "B" ? htfPremiumDiscountData.htf4hRange : matrixType === "C" ? htfPremiumDiscountData.htf1dRange : undefined;
  if (!valid(r) || !Number.isFinite(price)) return "1H";
  const span = r.high - r.low;
  const extreme = price >= r.low + 0.8 * span || price <= r.low + 0.2 * span;
  return extreme ? (matrixType === "B" ? "4H" : "1D") : "1H";
}
