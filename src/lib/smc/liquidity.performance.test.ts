import { describe, expect, it } from "vitest";
import type { Candle } from "./types";
import { buildLiquidityPools } from "./liquidity";

function candle(ts: number, high: number, low: number): Candle {
  return { ts, open: (high + low) / 2, high, low, close: (high + low) / 2, volume: 1 };
}

describe("buildLiquidityPools", () => {
  it("marks a swing high swept only by a later wick beyond the pip tolerance", () => {
    const candles = [
      candle(1, 10, 8), candle(2, 11, 8), candle(3, 12, 8),
      candle(4, 11, 8), candle(5, 10, 8), candle(6, 12.0000001, 8),
    ];
    const pools = buildLiquidityPools(candles);
    const highPool = pools.find((p) => p.side === "BSL" && p.ts === 3);
    expect(highPool?.swept).toBe(false);
  });

  it("uses later suffix extremes and never counts the swing candle itself", () => {
    const candles = [
      candle(1, 10, 8), candle(2, 11, 7), candle(3, 12, 6),
      candle(4, 11, 7), candle(5, 10, 8), candle(6, 13, 5),
    ];
    const pools = buildLiquidityPools(candles);
    const highPool = pools.find((p) => p.side === "BSL" && p.ts === 3);
    const lowPool = pools.find((p) => p.side === "SSL" && p.ts === 3);
    expect(highPool?.swept).toBe(true);
    expect(lowPool?.swept).toBe(true);
  });

  it("keeps pools unswept when there are no later candles", () => {
    const candles = [
      candle(1, 10, 8), candle(2, 11, 7), candle(3, 12, 6),
      candle(4, 11, 7), candle(5, 10, 8),
    ];
    const pools = buildLiquidityPools(candles);
    expect(pools.filter((p) => p.ts === 3).every((p) => !p.swept)).toBe(true);
  });
});
