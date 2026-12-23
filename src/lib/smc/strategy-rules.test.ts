import { describe, expect, it } from "vitest";
import {
  checkDirectionalFibZone,
  evaluateFirstPostBosLiquiditySweep,
  findFirstPoiEngulfingEntry,
} from "./strategy-rules";
import type { Candle } from "./types";

const candle = (ts: number, open: number, high: number, low: number, close: number): Candle => ({
  ts, open, high, low, close, volume: 1,
});

describe("directional strategy rules", () => {
  it("requires LONG below 30% and SHORT above 70% of the external range", () => {
    expect(checkDirectionalFibZone(120, 200, 100, "LONG").valid).toBe(true);
    expect(checkDirectionalFibZone(160, 200, 100, "LONG").valid).toBe(false);
    expect(checkDirectionalFibZone(180, 200, 100, "SHORT").valid).toBe(true);
    expect(checkDirectionalFibZone(140, 200, 100, "SHORT").valid).toBe(false);
    expect(checkDirectionalFibZone(130, 200, 100, "LONG").valid).toBe(false);
    expect(checkDirectionalFibZone(170, 200, 100, "SHORT").valid).toBe(false);
  });

  it("uses the first qualifying engulfing candle and its exact 50% range", () => {
    const candles = [
      candle(1, 105, 108, 101, 106),
      candle(2, 98, 112, 95, 110),
      candle(3, 101, 115, 97, 114),
    ];
    const result = findFirstPoiEngulfingEntry(candles, "LONG", 105, 100, 0);
    expect(result?.index).toBe(1);
    expect(result?.entryPrice).toBe(103.5);
  });

  it("does not skip the first post-BOS swing low for a later swept low", () => {
    const candles = [
      candle(0, 10, 11, 9, 10),
      candle(1, 10, 12, 9.5, 11),
      candle(2, 11, 11.5, 8, 10),
      candle(3, 10, 12, 9, 11),
      candle(4, 11, 13, 10, 12),
      candle(5, 12, 12.5, 9.5, 11),
      candle(6, 11, 12, 10, 11),
      candle(7, 11, 12, 9.7, 11),
      candle(8, 11, 12, 9.8, 11),
    ];
    const result = evaluateFirstPostBosLiquiditySweep(candles, "LONG", 0);
    expect(result.required).toBe(true);
    expect(result.swept).toBe(false);
    expect(result.level).toBe(9.5);
  });
});
