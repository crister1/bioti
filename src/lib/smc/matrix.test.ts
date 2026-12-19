import { describe, expect, it } from "vitest";
import { ALL_MATRICES, MATRIX_A, MATRIX_B, buildTimeframeViews, matrixFromLTF, tfRatio } from "./matrix";
import type { Candle } from "./types";

const mk = (ts: number): Candle => ({
  ts,
  open: 100,
  high: 102,
  low: 99,
  close: 101,
  volume: 10,
});

describe("timeframe matrix routing", () => {
  it("sets Matrix A to native M5 / M15 / M30 and leaves the other matrices unchanged", () => {
    expect(ALL_MATRICES.map((matrix) => `${matrix.ltf}/${matrix.mtf}/${matrix.htf}`)).toEqual([
      "M5/M15/M30",
      "M5/M15/1H",
      "M15/1H/4H",
      "M15/4H/1D",
    ]);
    expect(matrixFromLTF("M5")).toBe(MATRIX_B);
  });

  it("uses exact M5-to-M15 and M5-to-M30 ratios for Matrix A", () => {
    expect(MATRIX_A).toMatchObject({ ltf: "M5", mtf: "M15", htf: "M30" });
    expect(tfRatio("M5", "M15")).toBe(3);
    expect(tfRatio("M5", "M30")).toBe(6);
    const views = buildTimeframeViews(MATRIX_A, Array.from({ length: 6 }, (_, i) => mk(i * 300_000)));
    expect(views.mtf).toHaveLength(2);
    expect(views.htf).toHaveLength(1);
  });

  it("keeps Matrix A and B distinct even though both execute on M5", () => {
    expect(matrixFromLTF("M5", "A")).toBe(MATRIX_A);
    expect(matrixFromLTF("M5", "B")).toBe(MATRIX_B);
    expect(matrixFromLTF("M5")).toBe(MATRIX_B);
  });
});
