import { describe, expect, it } from "vitest";
import { findProtectedRejectionIndex } from "./institutional-structure";
import type { Candle } from "./types";

const c = (close: number): Candle => ({
  ts: 1, open: close, high: close + 1, low: close - 1, close, volume: 1,
});

describe("protected raid origin and reclaim ordering", () => {
  it("accepts a LOW reclaim before origin invalidation", () => {
    const candles = [c(98), c(101), c(100)];
    expect(findProtectedRejectionIndex(candles, "LOW", 0, 95, 99.5, 0.1, 3)).toBe(1);
  });

  it("cancels a LOW raid if origin closes through before a later reclaim", () => {
    const candles = [c(100), c(94), c(101)];
    expect(findProtectedRejectionIndex(candles, "LOW", 0, 95, 99.5, 0.1, 3)).toBe(-1);
  });

  it("accepts a HIGH reclaim before origin invalidation", () => {
    const candles = [c(102), c(99), c(100)];
    expect(findProtectedRejectionIndex(candles, "HIGH", 0, 105, 99.5, 0.1, 3)).toBe(1);
  });

  it("cancels a HIGH raid if origin closes through before a later reclaim", () => {
    const candles = [c(100), c(106), c(99)];
    expect(findProtectedRejectionIndex(candles, "HIGH", 0, 105, 99.5, 0.1, 3)).toBe(-1);
  });

  it("does not accept a reclaim outside the configured rejection window", () => {
    // Closes equal to the pool are not a reclaim; the first reclaim is
    // deliberately placed at index 4, outside the three-bar window.
    const candles = [c(100), c(99.5), c(99.5), c(99.5), c(101)];
    expect(findProtectedRejectionIndex(candles, "LOW", 0, 95, 99.5, 0.1, 3)).toBe(-1);
  });
});
