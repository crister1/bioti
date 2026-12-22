import { describe, expect, it } from "vitest";
import type { POI } from "./types";
import { shiftPoiToStopAndExtendStop } from "./pipeline";

function poi(direction: "LONG" | "SHORT"): POI {
  return {
    ob: { high: 110, low: 100, mid: 105, direction, ts: 123 },
    fvg: { high: 109, low: 101, mid: 105, direction, ts: 123 },
    status: "VALID_PROTECTED",
    label: direction === "LONG" ? "Protected Low" : "Protected High",
  };
}

describe("equal-distance OB and stop translation", () => {
  it("moves a LONG OB stop-side edge to the former SL and extends SL by the same gap", () => {
    const source = poi("LONG");
    const result = shiftPoiToStopAndExtendStop(source, 95);

    expect(result.shiftDistance).toBe(-5);
    expect(result.poi.ob).toEqual({ high: 105, low: 95, mid: 100, direction: "LONG", ts: 123 });
    expect(result.stopLoss).toBe(90);
    expect(result.poi.ob.high - result.poi.ob.low).toBe(10);
    expect(result.poi.ob.low - result.stopLoss).toBe(5);
    expect(source.ob).toEqual({ high: 110, low: 100, mid: 105, direction: "LONG", ts: 123 });
  });

  it("moves a SHORT OB stop-side edge to the former SL and extends SL by the same gap", () => {
    const result = shiftPoiToStopAndExtendStop(poi("SHORT"), 115);

    expect(result.shiftDistance).toBe(5);
    expect(result.poi.ob).toEqual({ high: 115, low: 105, mid: 110, direction: "SHORT", ts: 123 });
    expect(result.stopLoss).toBe(120);
    expect(result.poi.ob.high - result.stopLoss).toBe(-5);
  });

  it("leaves invalid, malformed, or inward-facing geometry unchanged", () => {
    const pending = { ...poi("LONG"), status: "PENDING" as const };
    expect(shiftPoiToStopAndExtendStop(pending, 95)).toEqual({
      poi: pending, stopLoss: 95, shiftDistance: 0,
    });
    expect(shiftPoiToStopAndExtendStop(poi("LONG"), 105).shiftDistance).toBe(0);
    expect(shiftPoiToStopAndExtendStop(poi("SHORT"), 105).shiftDistance).toBe(0);
    expect(shiftPoiToStopAndExtendStop(poi("LONG"), Number.NaN).stopLoss).toBe(Number.NaN);
  });
});
