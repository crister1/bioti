import { describe, expect, it } from "vitest";
import { ALL_MATRICES, MATRIX_A, buildTimeframeViews, matrixFromLTF, tfRatio } from "./matrix";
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
  it("sets Matrix A to native M3 / M5 / M15 and leaves the other matrices unchanged", () => {
    expect(ALL_MATRICES.map((matrix) => `${matrix.ltf}/${matrix.mtf}/${matrix.htf}`)).toEqual([
      "M3/M5/M15",
      "M5/M15/1H",
      "M15/1H/4H",
      "M15/4H/1D",
    ]);
    expect(matrixFromLTF("M3")).toBe(MATRIX_A);
  });

  it("does not fabricate M5 candles by grouping M3 candles", () => {
    expect(tfRatio("M3", "M5")).toBe(0);
    const views = buildTimeframeViews(MATRIX_A, Array.from({ length: 10 }, (_, i) => mk(i * 180_000)));
    expect(views.mtf).toEqual([]);
  });

  it("can form an exact 15-minute view from five consecutive native M3 candles", () => {
    expect(tfRatio("M3", "M15")).toBe(5);
    const views = buildTimeframeViews(MATRIX_A, Array.from({ length: 5 }, (_, i) => mk(i * 180_000)));
    expect(views.htf).toHaveLength(1);
    expect(views.htf[0]).toMatchObject({ ts: 0, open: 100, high: 102, low: 99, close: 101, volume: 50 });
  });
});
