import { describe, expect, it } from "vitest";
import type { Candle } from "./types";
import { evaluateLTFExecution } from "./institutional-execution";

const candle = (ts: number, open = 100, high = 105, low = 95, close = 100): Candle => ({
  ts, open, high, low, close, volume: 1,
});

describe("LTF execution confirmation", () => {
  it("accepts a closed bullish engulfing candle after the POI tap", () => {
    const candles = [
      candle(0), candle(1), candle(2), candle(3, 105, 106, 98, 99),
      candle(4, 98, 107, 97, 106),
    ];
    const result = evaluateLTFExecution(candles, "LONG", 110, 90, 1);
    expect(result.triggered).toBe(true);
    expect(result.model).toBe("ENGULFING");
    expect(result.detail).toContain("engulfing");
  });

  it("accepts a CHoCH body close beyond the swing even when the candle itself is opposite-colored", () => {
    const candles = [
      candle(0), candle(1), candle(2), candle(3, 100, 106, 95, 101),
      candle(4, 110, 112, 99, 106),
    ];
    const result = evaluateLTFExecution(candles, "LONG", 110, 90, 1, 105);
    expect(result.triggered).toBe(true);
    expect(result.model).toBe("CHOCH_BODY");
  });

  it("rejects a wick-only break without a body close", () => {
    const candles = [
      candle(0), candle(1), candle(2), candle(3, 100, 106, 95, 100),
      candle(4, 100, 108, 99, 104),
    ];
    const result = evaluateLTFExecution(candles, "LONG", 110, 90, 1, 105);
    expect(result.triggered).toBe(false);
    expect(result.trapDetected).toBe("WICK_BREAK_ONLY");
  });

  it("does not trigger before price has tapped the OB", () => {
    const candles = [
      candle(0, 100, 105, 95, 100), candle(1), candle(2),
      candle(3, 105, 106, 101, 102), candle(4, 101, 108, 100, 107),
    ];
    const result = evaluateLTFExecution(candles, "LONG", 90, 80, 1);
    expect(result.triggered).toBe(false);
    expect(result.trapDetected).toBe("PREMATURE_CHOTCH");
  });
});
