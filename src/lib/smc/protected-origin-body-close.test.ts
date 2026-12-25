import { describe, expect, it } from "vitest";
import { findProtectedBosIndex, findProtectedRejectionIndex } from "./institutional-structure";
import type { Candle } from "./types";

const c = (close: number): Candle => ({
  ts: 1, open: close, high: close + 1, low: close - 1, close, volume: 1,
});

describe("protected-origin body-close invalidation consistency", () => {
  it("cancels a LOW raid on any body close below its origin, even within sweep tolerance", () => {
    const candles = [c(100), c(99.99), c(101)];
    expect(findProtectedRejectionIndex(candles, "LOW", 0, 100, 100.5, 0.1, 3)).toBe(-1);
    expect(findProtectedBosIndex(candles, "LOW", 0, 100, 110, 0, 0.1)).toBe(-1);
  });

  it("cancels a HIGH raid on any body close above its origin, even within sweep tolerance", () => {
    const candles = [c(100), c(100.01), c(99)];
    expect(findProtectedRejectionIndex(candles, "HIGH", 0, 100, 99.5, 0.1, 3)).toBe(-1);
    expect(findProtectedBosIndex(candles, "HIGH", 0, 100, 90, 0, 0.1)).toBe(-1);
  });

  it("allows a close exactly at the origin without treating it as a breach", () => {
    const low = [c(100), c(100), c(101)];
    const high = [c(100), c(100), c(99)];
    expect(findProtectedRejectionIndex(low, "LOW", 0, 100, 100.5, 0.1, 3)).toBe(2);
    expect(findProtectedRejectionIndex(high, "HIGH", 0, 100, 99.5, 0.1, 3)).toBe(2);
  });
});
