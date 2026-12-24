import { describe, expect, it } from "vitest";
import type { Candle } from "./types";
import { detectKillzone, opposingInternalFvgTarget } from "./pipeline";

const candle = (ts: number, high: number, low: number): Candle => ({
  ts, open: (high + low) / 2, high, low, close: (high + low) / 2, volume: 100,
});

describe("institutional execution windows", () => {
  it("allows only the exact London and New York UTC windows", () => {
    const utc = (hour: number, minute = 0) => Date.UTC(2026, 11, 24, hour, minute);
    expect(detectKillzone(utc(7)).name).toBe("LONDON");
    expect(detectKillzone(utc(9, 59)).active).toBe(true);
    expect(detectKillzone(utc(10)).active).toBe(false);
    expect(detectKillzone(utc(12)).name).toBe("NEW YORK");
    expect(detectKillzone(utc(14, 59)).active).toBe(true);
    expect(detectKillzone(utc(15)).active).toBe(false);
  });
});

describe("opposing internal FVG TP1 selection", () => {
  it("selects the nearest bearish FVG midpoint above a long entry and below TP2", () => {
    const candles = [
      candle(1, 105, 100), candle(2, 104, 101), candle(3, 99, 98),
      candle(4, 108, 103), candle(5, 107, 104), candle(6, 102, 101),
    ];
    expect(opposingInternalFvgTarget(candles, 98, 110, "LONG")).toBe(99.5);
  });

  it("selects the nearest bullish FVG midpoint below a short entry and above TP2", () => {
    const candles = [
      candle(1, 100, 95), candle(2, 99, 94), candle(3, 104, 102),
      candle(4, 98, 93), candle(5, 97, 92), candle(6, 101, 99),
    ];
    expect(opposingInternalFvgTarget(candles, 102, 90, "SHORT")).toBe(101);
  });

  it("returns no FVG target when the imbalance is outside the entry-to-TP2 path", () => {
    const candles = [candle(1, 105, 100), candle(2, 104, 101), candle(3, 99, 98)];
    expect(opposingInternalFvgTarget(candles, 98, 99, "LONG")).toBeNull();
  });
});
