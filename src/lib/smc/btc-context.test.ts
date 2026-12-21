import { describe, expect, it } from "vitest";
import { validateBtcProviderSources } from "./btc-context";

describe("BTC confluence provider consistency", () => {
  it("accepts three sufficiently populated streams from one provider", () => {
    const result = validateBtcProviderSources([
      { timeframe: "M1", source: "mexc", candleCount: 500 },
      { timeframe: "M5", source: "mexc", candleCount: 300 },
      { timeframe: "M15", source: "mexc", candleCount: 100 },
    ]);
    expect(result.valid).toBe(true);
    expect(result.source).toBe("mexc");
  });

  it("rejects mixed-provider BTC timeframe streams", () => {
    const result = validateBtcProviderSources([
      { timeframe: "M1", source: "mexc", candleCount: 500 },
      { timeframe: "M5", source: "bitget", candleCount: 300 },
      { timeframe: "M15", source: "mexc", candleCount: 100 },
    ]);
    expect(result.valid).toBe(false);
    expect(result.source).toBeNull();
  });

  it("rejects missing provider identity and unavailable streams", () => {
    expect(validateBtcProviderSources([
      { timeframe: "M1", source: "none", candleCount: 500 },
      { timeframe: "M5", source: "mexc", candleCount: 300 },
      { timeframe: "M15", source: "mexc", candleCount: 100 },
    ]).valid).toBe(false);
    expect(validateBtcProviderSources([
      { timeframe: "M1", source: "mexc", candleCount: 500 },
      { timeframe: "M5", source: "mexc", candleCount: 0 },
      { timeframe: "M15", source: "mexc", candleCount: 100 },
    ]).valid).toBe(false);
  });

  it("requires exactly the three BTC timeframe streams", () => {
    expect(validateBtcProviderSources([
      { timeframe: "M1", source: "mexc", candleCount: 500 },
      { timeframe: "M5", source: "mexc", candleCount: 300 },
    ]).valid).toBe(false);
  });
});
