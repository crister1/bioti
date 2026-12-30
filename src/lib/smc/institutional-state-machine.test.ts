import { describe, expect, it } from "vitest";
import type { Candle } from "./types";
import { findDisplacementFvgIndex, findFirstConfirmedBreakIndex } from "./institutional-state-machine";

const candle = (ts: number, close: number, high = close + 1, low = close - 1): Candle => ({
  ts, open: close, high, low, close, volume: 100,
});

function suffixExtremes(candles: Candle[]) {
  const min = new Array<number>(candles.length + 1).fill(Infinity);
  const max = new Array<number>(candles.length + 1).fill(-Infinity);
  for (let i = candles.length - 1; i >= 0; i--) {
    min[i] = Math.min(candles[i].close, min[i + 1]);
    max[i] = Math.max(candles[i].close, max[i + 1]);
  }
  return { min, max };
}

describe("institutional displacement chronology", () => {
  it("waits for protected-pivot confirmation, then anchors BOS to the first qualifying close", () => {
    const candles = [candle(0, 100), candle(1, 106), candle(2, 108), candle(3, 109), candle(4, 110)];
    const suffix = suffixExtremes(candles);
    // The close at index 1 is before the protected pivot's two right bars have closed.
    expect(findFirstConfirmedBreakIndex(candles, 0, 105, 95, "LONG", suffix.min, suffix.max)).toBe(3);
  });

  it("rejects a first BOS whose protected origin is later invalidated", () => {
    const candles = [candle(0, 100), candle(1, 101), candle(2, 102), candle(3, 106), candle(4, 94), candle(5, 108)];
    const suffix = suffixExtremes(candles);
    expect(findFirstConfirmedBreakIndex(candles, 0, 105, 95, "LONG", suffix.min, suffix.max)).toBe(-1);
  });

  it("uses the bearish mirror for first confirmed BOS", () => {
    const candles = [candle(0, 100), candle(1, 99), candle(2, 98), candle(3, 94), candle(4, 92)];
    const suffix = suffixExtremes(candles);
    expect(findFirstConfirmedBreakIndex(candles, 0, 95, 105, "SHORT", suffix.min, suffix.max)).toBe(1);
  });
});

describe("three-candle displacement FVG", () => {
  it("recognizes a bullish FVG completed on the BOS candle", () => {
    const candles = [
      candle(0, 10, 10.5, 9.5),
      candle(1, 10.2, 10.8, 10),
      candle(2, 11, 11.5, 10.7),
      candle(3, 12, 12.5, 11),
    ];
    expect(findDisplacementFvgIndex(candles, 3, "LONG")).toBe(3);
  });

  it("recognizes a bullish FVG completed within the two-candle displacement continuation", () => {
    const candles = [
      candle(0, 9.8, 10, 9.5),
      candle(1, 10.2, 10.5, 10),
      candle(2, 10.4, 10.8, 10.1),
      candle(3, 10.6, 10.9, 10.2),
      candle(4, 11.2, 11.5, 11),
    ];
    expect(findDisplacementFvgIndex(candles, 3, "LONG")).toBe(4);
  });

  it("does not accept an FVG formed well after the displacement window", () => {
    const candles = [
      candle(0, 10, 10.5, 9.5),
      candle(1, 10.2, 10.8, 10),
      candle(2, 10.4, 10.9, 10.1),
      candle(3, 10.5, 10.9, 10.2),
      candle(4, 10.6, 11, 10.3),
      candle(5, 10.7, 11.1, 10.4),
      candle(6, 12, 12.5, 11.5),
    ];
    expect(findDisplacementFvgIndex(candles, 3, "LONG")).toBe(-1);
  });

  it("recognizes the bearish mirror", () => {
    const candles = [
      candle(0, 10, 10.5, 9.5),
      candle(1, 9.8, 10, 9.2),
      candle(2, 9.5, 9.9, 9),
      candle(3, 8.5, 8.9, 8),
    ];
    expect(findDisplacementFvgIndex(candles, 3, "SHORT")).toBe(3);
  });
});
