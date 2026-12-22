import { describe, expect, it } from "vitest";
import { detectSupplyDemandZones } from "./supply-demand";
import type { Candle } from "./types";

const c = (ts: number, open: number, high: number, low: number, close: number): Candle => ({
  ts, open, high, low, close, volume: 1,
});

describe("independent supply and demand base detection", () => {
  it("detects a demand base from 2 overlapping candles before a bullish structure break", () => {
    const candles = [
      c(0, 9, 10, 8.5, 9.5),
      c(1, 9.5, 11, 9, 10),
      c(2, 10, 12, 9.5, 11),
      c(3, 10, 10.5, 9, 9.5),
      c(4, 9.5, 10.5, 9, 9.8),
      c(5, 9.8, 10.8, 9.4, 10.2),
      c(6, 10.2, 14, 10.1, 13),
    ];
    const zones = detectSupplyDemandZones(candles, "LONG");
    expect(zones).toHaveLength(1);
    expect(zones[0]).toMatchObject({
      kind: "DEMAND",
      direction: "LONG",
      high: 10.8,
      low: 9,
      startIndex: 4,
      endIndex: 5,
      displacementIndex: 6,
      brokenLevel: 12,
      invalidated: false,
    });
  });

  it("detects a supply base from 2 overlapping candles before a bearish structure break", () => {
    const candles = [
      c(0, 11, 11.5, 10, 10.5),
      c(1, 10.5, 11, 9, 10),
      c(2, 10, 10.5, 8, 9),
      c(3, 10, 11, 9.5, 10.5),
      c(4, 10.5, 11, 9.5, 10.2),
      c(5, 10.2, 10.8, 9.2, 9.8),
      c(6, 9.8, 9.9, 6, 7),
    ];
    const zones = detectSupplyDemandZones(candles, "SHORT");
    expect(zones).toHaveLength(1);
    expect(zones[0]).toMatchObject({
      kind: "SUPPLY",
      direction: "SHORT",
      high: 11,
      low: 9.2,
      startIndex: 4,
      endIndex: 5,
      displacementIndex: 6,
      brokenLevel: 8,
    });
  });

  it("rejects a one-candle base and a two-candle base without shared overlap", () => {
    const oneCandleBase = [
      c(0, 9, 10, 8.5, 9.5),
      c(1, 9.5, 11, 9, 10),
      c(2, 10, 12, 9.5, 11),
      c(3, 10, 10.5, 9, 9.5),
      c(4, 9.5, 10.5, 9, 9.8),
      c(5, 10.2, 14, 10.1, 13),
    ];
    expect(detectSupplyDemandZones(oneCandleBase, "LONG")).toHaveLength(0);
  });

  it("invalidates demand only on a source-candle close below its full base", () => {
    const candles = [
      c(0, 9, 10, 8.5, 9.5),
      c(1, 9.5, 11, 9, 10),
      c(2, 10, 12, 9.5, 11),
      c(3, 10, 10.5, 9, 9.5),
      c(4, 9.5, 10.5, 9, 9.8),
      c(5, 9.8, 10.8, 9.4, 10.2),
      c(6, 10.2, 14, 10.1, 13),
      c(7, 9.2, 9.3, 8.8, 8.9),
    ];
    const zone = detectSupplyDemandZones(candles, "LONG")[0];
    expect(zone?.invalidated).toBe(true);
    expect(zone?.invalidationIndex).toBe(7);
  });
});
