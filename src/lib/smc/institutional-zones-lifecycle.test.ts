import { describe, expect, it } from "vitest";
import { assessObLifecycle, detectInstitutionalOBs } from "./institutional-zones";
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

const ohlc = (ts: number, open: number, high: number, low: number, close: number): Candle => ({
  ts, open, high, low, close, volume: 1,
});

describe("institutional OB directional anatomy and validity", () => {
  const bullishSequence = (obOpen = 103, obClose = 101, postBosClose = 106): Candle[] => [
    ohlc(1, 101, 103, 99.5, 102),
    ohlc(2, 101, 105, 100, 103),
    ohlc(3, obOpen, 104, 99.8, obClose),
    ohlc(4, 101, 105.5, 100.5, 105.2),
    ohlc(5, 105, 106, 104.5, 105.5),
    ohlc(6, postBosClose, 107, 105, postBosClose),
    ohlc(7, postBosClose, 107.5, 105.5, postBosClose + 0.2),
  ];

  const bearishSequence = (obOpen = 101, obClose = 103, postBosClose = 99): Candle[] => [
    ohlc(1, 103, 104, 101, 102),
    ohlc(2, 103, 105, 100, 102),
    ohlc(3, obOpen, 105.2, 100.5, obClose),
    ohlc(4, 103, 104, 99.5, 99.8),
    ohlc(5, 99.5, 100, 98.5, 99),
    ohlc(6, 99, Math.max(99.5, postBosClose + 0.5), 97.5, postBosClose),
    ohlc(7, postBosClose, Math.max(99, postBosClose + 0.5), 97, postBosClose - 0.2),
  ];

  it("accepts a bullish OB only when its origin candle is bearish", () => {
    const result = detectInstitutionalOBs(bullishSequence(), "LONG");
    expect(result).toHaveLength(1);
    expect(result[0].direction).toBe("LONG");
    expect(result[0].candle.close).toBeLessThan(result[0].candle.open);
    expect(result[0].isValid).toBe(true);
  });

  it("rejects bullish OB candidates whose origin candle is bullish or a doji", () => {
    expect(detectInstitutionalOBs(bullishSequence(101, 103), "LONG")).toHaveLength(0);
    expect(detectInstitutionalOBs(bullishSequence(102, 102), "LONG")).toHaveLength(0);
  });

  it("accepts a bearish OB only when its origin candle is bullish", () => {
    const result = detectInstitutionalOBs(bearishSequence(), "SHORT");
    expect(result).toHaveLength(1);
    expect(result[0].direction).toBe("SHORT");
    expect(result[0].candle.close).toBeGreaterThan(result[0].candle.open);
    expect(result[0].isValid).toBe(true);
  });

  it("rejects bearish OB candidates whose origin candle is bearish or a doji", () => {
    expect(detectInstitutionalOBs(bearishSequence(103, 101), "SHORT")).toHaveLength(0);
    expect(detectInstitutionalOBs(bearishSequence(102, 102), "SHORT")).toHaveLength(0);
  });

  it("rejects a bearish OB after a body close through its Rule 6 midpoint", () => {
    const result = detectInstitutionalOBs(bearishSequence(101, 103, 103), "SHORT");
    expect(result).toHaveLength(0);
  });
});

