import { describe, expect, it } from "vitest";
import { externalPoolWasAlreadySwept } from "./external-liquidity";
import type { Candle } from "./types";

const candle = (low: number, high: number): Candle => ({
  ts: 1, open: (low + high) / 2, high, low, close: (low + high) / 2, volume: 1,
});

describe("external protected-level pool reuse", () => {
  it("rejects a LOW external pool swept between its formation and candidate", () => {
    const candles = [candle(100, 105), candle(99.95, 105), candle(99.89, 105), candle(98, 105)];
    expect(externalPoolWasAlreadySwept(candles, "LOW", 100, 0, 3, 0.1)).toBe(true);
    expect(externalPoolWasAlreadySwept(candles, "LOW", 100, 0, 2, 0.1)).toBe(false);
  });

  it("rejects a HIGH external pool swept between its formation and candidate", () => {
    const candles = [candle(95, 100), candle(95, 100.05), candle(95, 100.11), candle(95, 102)];
    expect(externalPoolWasAlreadySwept(candles, "HIGH", 100, 0, 3, 0.1)).toBe(true);
    expect(externalPoolWasAlreadySwept(candles, "HIGH", 100, 0, 2, 0.1)).toBe(false);
  });

  it("does not count a candle at the candidate index as a prior sweep", () => {
    const candles = [candle(100, 105), candle(99, 105)];
    expect(externalPoolWasAlreadySwept(candles, "LOW", 100, 0, 1, 0.1)).toBe(false);
  });
});
