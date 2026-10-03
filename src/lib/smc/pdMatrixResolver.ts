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
