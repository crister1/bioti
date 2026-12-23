import { describe, expect, it } from "vitest";
import type { Candle } from "./types";
import { structuralBias } from "./bias";

function bullishProtectedLowWithInternalBearishNoise(): Candle[] {
  const candles: Candle[] = Array.from({ length: 30 }, (_, i) => ({
    ts: i * 3_600_000,
    open: 100,
    high: 105,
    low: 95,
    close: 100,
    volume: 1,
  }));

  // Established external equal-low pool.
  candles[4] = { ...candles[4], low: 90 };
  candles[10] = { ...candles[10], low: 90.01 };
  // Opposing swing high that must be broken after the raid/reclaim.
  candles[13] = { ...candles[13], high: 110 };
  // External sell-side raid creates the protected low.
  candles[16] = { ...candles[16], open: 94, low: 88, close: 95 };
  candles[17] = { ...candles[17], open: 95, close: 96 };
  // Directional body-close BOS and a second close holding above the level.
  candles[19] = { ...candles[19], open: 100, high: 112, close: 111 };
  candles[20] = { ...candles[20], open: 111, high: 113, close: 112 };
  for (let i = 21; i < candles.length; i++) {
    candles[i] = { ...candles[i], open: 112, high: 114, low: 100, close: 112 };
  }

  // A later isolated bearish close through an internal swing is not a reversal
  // while the external protected low remains intact.
  candles[24] = { ...candles[24], open: 112, high: 113, low: 99, close: 99.5 };
  return candles;
}

describe("matrix structural bias", () => {
  it("keeps bullish bias when only an internal swing is broken and the external protected low holds", () => {
    const result = structuralBias(bullishProtectedLowWithInternalBearishNoise(), "1H");
    expect(result.dir).toBe("LONG");
    expect(result.reason).toContain("bullish protected low");
  });
});
