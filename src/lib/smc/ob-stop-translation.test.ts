import { describe, expect, it } from "vitest";
import type { Candle, POI } from "./types";
import { movePoiToChochConfirmationCandle } from "./pipeline";

function poi(direction: "LONG" | "SHORT"): POI {
  return {
    ob: { high: 110, low: 100, mid: 105, direction, ts: 123 },
    fvg: { high: 109, low: 101, mid: 105, direction, ts: 123 },
    status: "VALID_PROTECTED",
    label: direction === "LONG" ? "Protected Low" : "Protected High",
  };
}
function candle(high: number, low: number): Candle {
  return { ts: 456, open: low + (high - low) * 0.25, high, low, close: low + (high - low) * 0.75, volume: 10 };
}

describe("execution OB uses the full CHoCH confirmation candle", () => {
  it("replaces a LONG OB with the full candle range and translates SL by the low-edge displacement", () => {
    const source = poi("LONG");
    const result = movePoiToChochConfirmationCandle(source, candle(125, 95), 90);
    expect(result.poi.ob).toEqual({ high: 125, low: 95, mid: 110, direction: "LONG", ts: 456 });
    expect(result.shiftDistance).toBe(-5);
    expect(result.stopLoss).toBe(85);
    expect(result.poi.ob.low - result.stopLoss).toBe(10);
    expect(result.poi.fvg).toBeUndefined();
    expect(source.ob).toEqual({ high: 110, low: 100, mid: 105, direction: "LONG", ts: 123 });
  });

  it("replaces a SHORT OB with the full candle range and translates SL by the high-edge displacement", () => {
    const result = movePoiToChochConfirmationCandle(poi("SHORT"), candle(115, 85), 120);
    expect(result.poi.ob).toEqual({ high: 115, low: 85, mid: 100, direction: "SHORT", ts: 456 });
    expect(result.shiftDistance).toBe(5);
    expect(result.stopLoss).toBe(125);
    expect(result.stopLoss - result.poi.ob.high).toBe(10);
  });

  it("does not alter the POI or stop without a valid confirmation candle or protected POI", () => {
    const source = poi("LONG");
    expect(movePoiToChochConfirmationCandle(source, undefined, 90)).toEqual({ poi: source, stopLoss: 90, shiftDistance: 0 });
    expect(movePoiToChochConfirmationCandle(source, candle(100, 100), 90)).toEqual({ poi: source, stopLoss: 90, shiftDistance: 0 });
    const pending = { ...source, status: "PENDING" as const };
    expect(movePoiToChochConfirmationCandle(pending, candle(125, 95), 90)).toEqual({ poi: pending, stopLoss: 90, shiftDistance: 0 });
  });
});
