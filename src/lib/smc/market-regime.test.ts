import { describe, expect, it } from "vitest";
import { calculateEfficiencyRatio, classifyMarketRegime } from "./market-regime";
import type { Candle } from "./types";

function candlesFromCloses(closes: number[], range = 0.5): Candle[] {
  return closes.map((close, i) => {
    const open = i === 0 ? close : closes[i - 1];
    return {
      ts: i * 60_000,
      open,
      close,
      high: Math.max(open, close) + range,
      low: Math.min(open, close) - range,
      volume: 100,
    };
  });
}

describe("market regime classification", () => {
  it("identifies aligned directional structure with efficient movement as trending", () => {
    const closes = Array.from({ length: 70 }, (_, i) => 100 + i);
    const result = classifyMarketRegime({
      htfCandles: candlesFromCloses(closes),
      mtfCandles: candlesFromCloses(closes.slice(-40)),
      htfBias: "LONG",
      mtfBias: "LONG",
    });
    expect(result.regime).toBe("TRENDING");
    expect(result.direction).toBe("LONG");
    expect(result.confidence).toBe("HIGH");
    expect(result.volatility).toBe("NORMAL");
  });

  it("identifies low-efficiency structure with both timeframes ranging", () => {
    const closes = Array.from({ length: 70 }, (_, i) => 100 + (i % 2 ? 0.2 : 0));
    const result = classifyMarketRegime({
      htfCandles: candlesFromCloses(closes),
      mtfCandles: candlesFromCloses(closes.slice(-40)),
      htfBias: "RANGING",
      mtfBias: "RANGING",
    });
    expect(result.regime).toBe("RANGING");
    expect(result.direction).toBeNull();
    expect(result.confidence).toBe("HIGH");
  });

  it("marks mixed HTF and MTF structure as transitional without flipping trade bias", () => {
    const closes = Array.from({ length: 70 }, (_, i) => 100 + i);
    const result = classifyMarketRegime({
      htfCandles: candlesFromCloses(closes),
      mtfCandles: candlesFromCloses(closes.slice(-40)),
      htfBias: "LONG",
      mtfBias: "SHORT",
    });
    expect(result.regime).toBe("TRANSITIONAL");
    expect(result.direction).toBeNull();
    expect(result.reason).toContain("mixed");
  });

  it("does not label weak directional efficiency as a confirmed trend", () => {
    const closes = Array.from({ length: 70 }, (_, i) => 100 + (i % 2 ? 0.3 : 0));
    const result = classifyMarketRegime({
      htfCandles: candlesFromCloses(closes),
      mtfCandles: candlesFromCloses(closes.slice(-40)),
      htfBias: "LONG",
      mtfBias: "LONG",
    });
    expect(result.regime).toBe("TRANSITIONAL");
  });

  it("marks expanding volatility independently of the directional regime", () => {
    const closes = Array.from({ length: 70 }, (_, i) => 100 + i);
    const htf = candlesFromCloses(closes).map((c, i) => i >= 56
      ? { ...c, high: c.high + 12, low: c.low - 12 }
      : c);
    const result = classifyMarketRegime({
      htfCandles: htf,
      mtfCandles: candlesFromCloses(closes.slice(-40)),
      htfBias: "LONG",
      mtfBias: "LONG",
    });
    expect(result.regime).toBe("TRENDING");
    expect(result.volatility).toBe("EXPANDING");
    expect(result.volatilityRatio).toBeGreaterThan(1.35);
  });

  it("returns UNKNOWN rather than guessing with insufficient or invalid candles", () => {
    const short = candlesFromCloses(Array.from({ length: 15 }, (_, i) => 100 + i));
    const insufficient = classifyMarketRegime({
      htfCandles: short,
      mtfCandles: short,
      htfBias: "LONG",
      mtfBias: "LONG",
    });
    expect(insufficient.regime).toBe("UNKNOWN");
    expect(insufficient.confidence).toBe("LOW");

    const invalid = candlesFromCloses(Array.from({ length: 60 }, (_, i) => 100 + i));
    invalid[59] = { ...invalid[59], high: 1, low: 2 };
    expect(calculateEfficiencyRatio(invalid)).toBeNull();
  });
});
