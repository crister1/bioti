import { describe, expect, it } from "vitest";
import type { Candle } from "./types";
import { alignNativeBacktestHistory } from "./backtest-history";

const series = (start: number, count: number, interval: number): Candle[] =>
  Array.from({ length: count }, (_, i) => ({
    ts: start + i * interval,
    open: 1, high: 1, low: 1, close: 1, volume: 1,
  }));

describe("provider-native backtest history alignment", () => {
  it("uses the shared provider window and keeps native LTF warm-up bars", () => {
    const ltf = series(0, 1000, 60_000);
    const mtf = series(200 * 60_000, 100, 5 * 60_000);
    const htf = series(300 * 60_000, 30, 15 * 60_000);

    const aligned = alignNativeBacktestHistory(ltf, [mtf, htf], 20);
    expect(aligned).toBeDefined();
    expect(aligned?.from).toBe(300 * 60_000);
    expect(aligned?.to).toBe(300 * 60_000 + 29 * 15 * 60_000);
    expect(aligned?.candles[0].ts).toBe(280 * 60_000);
    expect(aligned?.supporting[0][0].ts).toBe(200 * 60_000);
    expect(aligned?.supporting[1].every((c) => c.ts <= aligned.to)).toBe(true);
  });

  it("returns no alignment when native feeds have no shared time range", () => {
    expect(alignNativeBacktestHistory(series(0, 10, 60_000), [series(20 * 60_000, 10, 60_000)])).toBeUndefined();
  });

  it("does not invent candles or fill timestamp gaps", () => {
    const ltf = [0, 60_000, 180_000, 240_000].map((ts) => ({
      ts, open: 1, high: 1, low: 1, close: 1, volume: 1,
    }));
    const mtf = series(0, 3, 120_000);
    const aligned = alignNativeBacktestHistory(ltf, [mtf], 0);
    expect(aligned?.candles.map((c) => c.ts)).toEqual([0, 60_000, 180_000, 240_000]);
  });
});
