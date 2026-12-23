import { describe, expect, it } from "vitest";
import type { Candle } from "./types";
import { detectLiquiditySweep } from "./sweep";

function candlesWithSweep(direction: "LONG" | "SHORT", levelBeyondOb: number): Candle[] {
  const candles: Candle[] = Array.from({ length: 22 }, (_, i) => ({
    ts: i * 60_000,
    open: 105,
    high: 110,
    low: 100,
    close: 105,
    volume: 1,
  }));

  if (direction === "LONG") {
    candles[10] = { ...candles[10], low: levelBeyondOb, close: 103 };
    candles[15] = { ...candles[15], open: 101, low: levelBeyondOb - 1, close: levelBeyondOb + 0.5 };
  } else {
    candles[10] = { ...candles[10], high: levelBeyondOb, close: 107 };
    candles[15] = { ...candles[15], open: 109, high: levelBeyondOb + 1, close: levelBeyondOb - 0.5 };
  }
  return candles;
}

describe("detectLiquiditySweep OB-relative qualification", () => {
  it("LONG tracks only sell-side liquidity below the selected OB", () => {
    const candles = candlesWithSweep("LONG", 98);
    const result = detectLiquiditySweep(candles, "LONG", {
      obHigh: 103,
      obLow: 99,
      poiCreatedTs: 0,
    });

    expect(result.swept).toBe(true);
    expect(result.level).toBe(98);
    expect(result.price).toBe(97);
    expect(result.index).toBe(15);
  });

  it("SHORT tracks only buy-side liquidity above the selected OB", () => {
    const candles = candlesWithSweep("SHORT", 112);
    const result = detectLiquiditySweep(candles, "SHORT", {
      obHigh: 111,
      obLow: 105,
      poiCreatedTs: 0,
    });

    expect(result.swept).toBe(true);
    expect(result.level).toBe(112);
    expect(result.price).toBe(113);
    expect(result.index).toBe(15);
  });

  it("does not treat liquidity inside the OB as the required sweep", () => {
    const longCandles = candlesWithSweep("LONG", 100);
    const shortCandles = candlesWithSweep("SHORT", 110);

    expect(detectLiquiditySweep(longCandles, "LONG", { obHigh: 103, obLow: 99 }).swept).toBe(false);
    expect(detectLiquiditySweep(shortCandles, "SHORT", { obHigh: 111, obLow: 105 }).swept).toBe(false);
  });

  it("ignores a qualifying wick raid that predates the selected OB", () => {
    const candles = candlesWithSweep("LONG", 98);
    const result = detectLiquiditySweep(candles, "LONG", {
      obHigh: 103,
      obLow: 99,
      poiCreatedTs: 16 * 60_000,
    });

    expect(result.swept).toBe(false);
  });
  it("uses the protected external level itself as swept liquidity when a later wick touches and reclaims it", () => {
    const candles = candlesWithSweep("LONG", 98);
    candles[18] = { ...candles[18], low: 98.5, close: 100 };
    const result = detectLiquiditySweep(candles, "LONG", {
      obHigh: 103,
      obLow: 99,
      poiCreatedTs: 16 * 60_000,
      protectedLevel: 99,
    });

    expect(result.swept).toBe(true);
    expect(result.level).toBe(99);
    expect(result.price).toBe(98.5);
    expect(result.index).toBe(18);
  });

  it("does not count a protected-level wick touch that closes beyond the protected level", () => {
    const candles = candlesWithSweep("LONG", 98);
    candles[18] = { ...candles[18], low: 98.5, close: 98.8 };
    const result = detectLiquiditySweep(candles, "LONG", {
      obHigh: 103,
      obLow: 99,
      poiCreatedTs: 16 * 60_000,
      protectedLevel: 99,
    });

    expect(result.swept).toBe(false);
  });

});