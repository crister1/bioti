import { describe, expect, it } from "vitest";
import { assessObLifecycle } from "./institutional-zones";
import type { Candle } from "./types";

const candle = (ts: number, high: number, low: number, close: number): Candle => ({
  ts, open: close, high, low, close, volume: 1,
});

describe("institutional POI lifecycle", () => {
  it("counts a continuous multi-candle visit as one mitigation episode", () => {
    const result = assessObLifecycle([
      candle(1, 12, 8, 10),
      candle(2, 11, 9, 10),
      candle(3, 11, 9, 10),
      candle(4, 13, 12, 12.5),
    ], 0, "LONG", 11, 9, 9.5);
    expect(result.tapCount).toBe(1);
    expect(result.isMitigated).toBe(true);
    expect(result.isSpent).toBe(false);
    expect(result.isInvalidated).toBe(false);
  });

  it("marks a second distinct visit as spent", () => {
    const result = assessObLifecycle([
      candle(1, 13, 12, 12.5),
      candle(2, 11, 9, 10),
      candle(3, 13, 12, 12.5),
      candle(4, 11, 9, 10),
    ], 0, "LONG", 11, 9, 9.5);
    expect(result.tapCount).toBe(2);
    expect(result.isSpent).toBe(true);
  });

  it("invalidates a bullish POI on a body close below its Rule 6 midpoint", () => {
    const result = assessObLifecycle([
      candle(1, 10, 8, 9),
      candle(2, 10, 8, 9.4),
      candle(3, 10, 8, 9.49),
    ], 0, "LONG", 11, 9, 9.5);
    expect(result.isInvalidated).toBe(true);
    expect(result.isSpent).toBe(true);
  });

  it("mirrors Rule 6 invalidation for a bearish POI", () => {
    const result = assessObLifecycle([
      candle(1, 12, 10, 11),
      candle(2, 12, 10, 12.5),
    ], 0, "SHORT", 12, 10, 11);
    expect(result.isInvalidated).toBe(true);
  });
});
