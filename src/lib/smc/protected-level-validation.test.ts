import { describe, expect, it } from "vitest";
import { findProtectedBosIndex } from "./institutional-structure";
import type { Candle } from "./types";

const c = (close: number, open = close): Candle => ({
  ts: 1, open, high: Math.max(open, close) + 1, low: Math.min(open, close) - 1, close, volume: 1,
});

describe("protected-level BOS sequencing", () => {
  it("does not accept a BOS that occurs before the reclaim", () => {
    const candles = [c(100), c(111, 100), c(100), c(105), c(112, 105)];
    expect(findProtectedBosIndex(candles, "LOW", 0, 95, 110, 2, 0.01)).toBe(-1);
  });

  it("accepts LONG BOS only after reclaim with a directional body and follow-through close", () => {
    const candles = [c(100), c(101), c(100), c(111, 100), c(112, 111)];
    expect(findProtectedBosIndex(candles, "LOW", 0, 95, 110, 2, 0.01)).toBe(3);
  });

  it("rejects a one-candle LONG break without a following hold", () => {
    const candles = [c(100), c(101), c(100), c(111, 100), c(109)];
    expect(findProtectedBosIndex(candles, "LOW", 0, 95, 110, 2, 0.01)).toBe(-1);
  });

  it("rejects LONG sequence when origin is invalidated before BOS", () => {
    const candles = [c(100), c(101), c(100), c(94, 100), c(111, 100), c(112, 111)];
    expect(findProtectedBosIndex(candles, "LOW", 0, 95, 110, 2, 0.01)).toBe(-1);
  });

  it("mirrors the reclaim and invalidation order for SHORT", () => {
    const valid = [c(100), c(99), c(100), c(89, 100), c(88, 89)];
    const invalid = [c(100), c(99), c(100), c(106, 100), c(89, 100)];
    expect(findProtectedBosIndex(valid, "HIGH", 0, 105, 90, 2, 0.01)).toBe(3);
    expect(findProtectedBosIndex(invalid, "HIGH", 0, 105, 90, 2, 0.01)).toBe(-1);
  });
});
