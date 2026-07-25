import type { Timeframe, TimeframeMatrix } from "./types";

export const MATRIX_A: TimeframeMatrix = { name: "A", label: "Scalping", ltf: "M1", mtf: "M15", htf: "1H" };
export const MATRIX_B: TimeframeMatrix = { name: "B", label: "Day Trade", ltf: "M5", mtf: "1H", htf: "4H" };
export const MATRIX_C: TimeframeMatrix = { name: "C", label: "Swing Blend", ltf: "M15", mtf: "1H", htf: "1D" };

export const ALL_MATRICES = [MATRIX_A, MATRIX_B, MATRIX_C];

export function matrixFromLTF(ltf: Timeframe): TimeframeMatrix {
  if (ltf === "M1") return MATRIX_A;
  if (ltf === "M5") return MATRIX_B;
  return MATRIX_C;
}

export function formatMatrix(m: TimeframeMatrix): string {
  return `${m.ltf} · MTF ${m.mtf} · HTF ${m.htf}`;
}

export function sessionFilterM1(ts: number, newsEvents: number[] = []): boolean {
  const d = new Date(ts);
  const hourUTC = d.getUTCHours();
  if (hourUTC >= 0 && hourUTC < 7) return false;
  for (const evt of newsEvents) {
    if (Math.abs(ts - evt) <= 10 * 60_000) return false;
  }
  return true;
}

export function calculateSpreadBuffer(spread: number): number {
  return spread * 1.5;
}