import { describe, expect, it } from "vitest";
import { validateBacktestProviderStreams } from "./backtest-provider";

describe("backtest provider consistency", () => {
  it("accepts complete native streams from one provider", () => {
    const result = validateBacktestProviderStreams([
      { timeframe: "M1", source: "mexc", candleCount: 1200, requestedCount: 2000 },
      { timeframe: "M5", source: "mexc", candleCount: 240, requestedCount: 500 },
      { timeframe: "M15", source: "mexc", candleCount: 80, requestedCount: 300 },
    ]);
    expect(result.valid).toBe(true);
    expect(result.provider).toBe("mexc");
  });

  it("rejects mixed-provider streams even when every stream has candles", () => {
    const result = validateBacktestProviderStreams([
      { timeframe: "M1", source: "mexc", candleCount: 1200, requestedCount: 2000 },
      { timeframe: "M5", source: "bitget", candleCount: 240, requestedCount: 500 },
      { timeframe: "M15", source: "mexc", candleCount: 80, requestedCount: 300 },
    ]);
    expect(result.valid).toBe(false);
    expect(result.provider).toBeNull();
  });

  it("rejects missing provider data and empty streams", () => {
    expect(validateBacktestProviderStreams([
      { timeframe: "M1", source: "none", candleCount: 0, requestedCount: 2000 },
    ]).valid).toBe(false);
    expect(validateBacktestProviderStreams([]).valid).toBe(false);
  });

  it("reports actual versus requested candle counts without requiring full history", () => {
    const result = validateBacktestProviderStreams([
      { timeframe: "M1", source: "mexc", candleCount: 450, requestedCount: 2000 },
      { timeframe: "M5", source: "mexc", candleCount: 90, requestedCount: 500 },
    ]);
    expect(result.valid).toBe(true);
    expect(result.diagnostics).toEqual(["M1 mexc: 450/2000", "M5 mexc: 90/500"]);
  });
});
