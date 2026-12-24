import { describe, expect, it } from "vitest";
import type { Candle, POI } from "./types";
import { evaluateSetup1, lastPoiTapCandle } from "./institutional";
import { unsweptHtfPoolsBeyondSL } from "./liquidity";

const mk = (ts: number, o: number, h: number, l: number, c: number, v = 100): Candle => ({
  ts, open: o, high: h, low: l, close: c, volume: v,
});

const poi: POI = {
  ob: { high: 102, low: 101, mid: 101.5, direction: "LONG", ts: 0 },
  fvg: { high: 102.5, low: 102, mid: 102.25, direction: "LONG", ts: 0 },
  status: "VALID_PROTECTED",
  label: "Protected Low",
  inducementPrice: 100,
};

describe("native-timeframe Setup 1 inducement", () => {
  it("uses the standard internal POI pullback pivot, not Entry A proximity", () => {
    const feed = [
      mk(0, 102.8, 103, 102.6, 102.8),
      mk(1, 102.5, 102.9, 102.2, 102.6), // IDM swing low above the LONG OB
      mk(2, 102.7, 102.9, 102.5, 102.8),
      mk(3, 102.4, 102.6, 102.4, 102.5), // second right-side confirmation candle
      mk(4, 102.4, 102.6, 102.19, 102.3), // sweep only after pivot confirmation
      mk(5, 101.8, 102.1, 101.5, 101.9), // subsequent POI tap
    ];
    const result = evaluateSetup1([{ tf: "M15", candles: feed }], { ...poi, inducementPrice: undefined }, "LONG");
    expect(result.state).toBe("AWAITING_LTF_CONFIRMATION");
    expect(result.idm).toBe(102.2);
    expect(result.idmTs).toBe(1);
    expect(result.sweepTs).toBe(5);
    expect(result.poiTapTs).toBe(6);
  });

  it("selects the latest completed discount IDM at the chart reference price 46,930", () => {
    const chartPoi: POI = {
      ob: { high: 46_920, low: 46_800, mid: 46_860, direction: "LONG", ts: 0 },
      status: "VALID_PROTECTED",
      label: "Protected Low",
    };
    const feed = [
      mk(0, 46_960, 46_970, 46_950, 46_960),
      mk(1, 46_940, 46_955, 46_930, 46_935), // older IDM
      mk(2, 46_945, 46_960, 46_940, 46_950),
      mk(3, 46_945, 46_960, 46_940, 46_950), // second right-side confirmation candle
      mk(4, 46_940, 46_950, 46_929.9, 46_935), // older sweep after confirmation
      mk(5, 46_850, 46_925, 46_810, 46_900), // older POI tap
      mk(6, 46_955, 46_970, 46_950, 46_960),
      mk(7, 46_940, 46_955, 46_930, 46_935), // latest IDM at 46,930
      mk(8, 46_945, 46_960, 46_940, 46_950),
      mk(9, 46_945, 46_960, 46_940, 46_950), // second right-side confirmation candle
      mk(10, 46_940, 46_950, 46_929.8, 46_935), // latest sweep after confirmation
      mk(11, 46_850, 46_925, 46_805, 46_900), // subsequent POI tap
    ];
    const result = evaluateSetup1(
      [{ tf: "30M", candles: feed }],
      chartPoi,
      "LONG",
      { high: 50_000, low: 44_000 },
    );
    expect(result.state).toBe("AWAITING_LTF_CONFIRMATION");
    expect(result.idm).toBe(46_930);
    expect(result.idmTs).toBe(7);
    expect(result.sweepTs).toBe(10);
    expect(result.poiTapTs).toBe(11);
  });

  it("rejects IDM pivots outside the active protected POI bounds", () => {
    const outside = [
      mk(0, 102.0, 102.2, 101.9, 102.0),
      mk(1, 101.9, 102.1, 101.8, 102.0), // IDM is inside the LONG OB
      mk(2, 102.1, 102.3, 101.95, 102.2),
      mk(3, 101.9, 102.1, 101.79, 101.9), // would sweep the invalid in-OB pivot
      mk(4, 101.8, 102.1, 101.5, 101.9),
    ];
    expect(evaluateSetup1([{ tf: "M5", candles: outside }], poi, "LONG").state).toBe("TRACKING");
    expect(evaluateSetup1(
      [{ tf: "M5", candles: outside }],
      { ...poi, ob: { ...poi.ob, direction: "SHORT" } },
      "LONG",
    ).state).toBe("TRACKING");
  });

  it("uses the last active-POI LTF tap before confirmation, never a later revisit", () => {
    const candles = [
      mk(1, 101.5, 101.8, 101.2, 101.6), // pre-sweep tap
      mk(3, 101.8, 102.0, 101.19, 101.7), // IDM sweep
      mk(4, 101.8, 102.1, 101.5, 101.9), // valid post-sweep tap
      mk(5, 101.7, 102.2, 101.4, 101.8), // later revisit, after confirmation
    ];
    expect(lastPoiTapCandle(candles, poi, 3, 4)?.ts).toBe(4);
    expect(lastPoiTapCandle(candles, poi, 3, 3)).toBeUndefined();
  });

  it("derives an independent IDM on each timeframe instead of reusing the HTF pivot", () => {
    const mtf = [
      mk(0, 102.8, 103, 102.5, 102.8),
      mk(1, 102.5, 102.9, 102.2, 102.6), // MTF IDM above the LONG OB
      mk(2, 102.7, 102.9, 102.5, 102.8),
      mk(3, 102.8, 103, 102.5, 102.7), // second right-side confirmation candle
      mk(4, 102.8, 103, 102.21, 102.7), // no MTF sweep
      mk(5, 102.8, 103, 102.5, 102.9),
    ];
    const ltf = [
      mk(0, 102.8, 103, 102.5, 102.8),
      mk(1, 102.6, 102.9, 102.4, 102.6), // LTF IDM above the LONG OB
      mk(2, 102.7, 102.9, 102.5, 102.8),
      mk(3, 102.8, 103, 102.5, 102.7), // second right-side confirmation candle
      mk(4, 102.8, 103, 102.389, 102.7), // sweep LTF IDM only after confirmation
      mk(5, 101.8, 102.1, 101.5, 101.9),
    ];
    const result = evaluateSetup1([
      { tf: "M15", candles: mtf },
      { tf: "M5", candles: ltf },
    ], { ...poi, inducementPrice: 100, inducementTs: 0 }, "LONG");
    expect(result.state).toBe("AWAITING_LTF_CONFIRMATION");
    expect(result.idmTf).toBe("M5");
    expect(result.idm).toBe(102.4);
    expect(result.idmTs).toBe(1);
    expect(result.sweepTs).toBe(4);
  });

  it("requires a post-pivot sweep before the subsequent POI tap", () => {
    const feed = [
      mk(0, 102.5, 103, 102.4, 102.5),
      mk(1, 102.5, 102.8, 102.45, 102.6), // no IDM pivot or sweep before the confirmed pivot
      mk(2, 102.5, 102.8, 102.2, 102.6), // IDM pivot above the LONG OB
      mk(3, 102.7, 103, 102.5, 102.8),
      mk(4, 102.8, 103, 102.5, 102.7), // second right-side confirmation candle
      mk(5, 102.8, 103, 102.19, 102.5), // valid sweep after pivot confirmation
      mk(6, 101.8, 102.2, 101.5, 101.9), // subsequent POI tap
    ];
    const result = evaluateSetup1([{ tf: "M5", candles: feed }], { ...poi, inducementTs: 2 }, "LONG");
    expect(result.state).toBe("AWAITING_LTF_CONFIRMATION");
    expect(result.idm).toBe(102.2);
    expect(result.idmTs).toBe(2);
    expect(result.sweepTs).toBe(4);
    expect(result.poiTapTs).toBe(5);
  });
});

describe("HTF-only protective liquidity beyond stop", () => {
  it("detects an unswept HTF swing pool beyond the stop", () => {
    const htf = [
      mk(0, 96, 98, 94, 96),
      mk(1, 96, 97, 92, 95),
      mk(2, 95, 96, 89, 94),
      mk(3, 94, 97, 93, 96),
      mk(4, 96, 98, 94, 97),
      mk(5, 97, 99, 95, 98),
    ];
    const beyond = unsweptHtfPoolsBeyondSL(htf, 90, "LONG");
    expect(beyond.some((pool) => pool.side === "SSL" && pool.price === 89 && !pool.swept)).toBe(true);
  });
});
