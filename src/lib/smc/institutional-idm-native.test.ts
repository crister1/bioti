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
      mk(0, 102.8, 103, 102.7, 102.8),
      mk(1, 102.5, 102.9, 102.5, 102.6),
      mk(2, 102.7, 102.9, 102.2, 102.8), // confirmed IDM pivot
      mk(3, 102.7, 102.9, 102.5, 102.8),
      mk(4, 102.6, 102.8, 102.4, 102.7), // second right-side confirmation
      mk(5, 102.4, 102.6, 102.19, 102.3), // sweep after confirmation
      mk(6, 101.8, 102.1, 101.5, 101.9), // subsequent POI tap
    ];
    const result = evaluateSetup1([{ tf: "M15", candles: feed }], { ...poi, inducementPrice: undefined }, "LONG");
    expect(result.state).toBe("AWAITING_LTF_CONFIRMATION");
    expect(result.idm).toBe(102.2);
    expect(result.idmTs).toBe(2);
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
      mk(0, 46_980, 46_990, 46_970, 46_980),
      mk(1, 46_960, 46_975, 46_950, 46_960),
      mk(2, 46_955, 46_970, 46_930, 46_950), // confirmed IDM at 46,930
      mk(3, 46_960, 46_980, 46_950, 46_970),
      mk(4, 46_955, 46_975, 46_945, 46_960), // second right-side confirmation
      mk(5, 46_940, 46_955, 46_929.8, 46_935), // sweep after confirmation
      mk(6, 46_850, 46_925, 46_805, 46_900), // subsequent POI tap
    ];
    const result = evaluateSetup1(
      [{ tf: "30M", candles: feed }],
      chartPoi,
      "LONG",
      { high: 50_000, low: 44_000 },
    );
    expect(result.state).toBe("AWAITING_LTF_CONFIRMATION");
    expect(result.idm).toBe(46_930);
    expect(result.idmTs).toBe(2);
    expect(result.sweepTs).toBe(5);
    expect(result.poiTapTs).toBe(6);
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

  it("invalidates an OB when its first post-BOS tap precedes the IDM sweep", () => {
    const feed = [
      mk(0, 102.8, 103, 102.7, 102.8),
      mk(1, 101.8, 102.1, 101.5, 101.9), // premature tap before the IDM pivot forms
      mk(2, 102.7, 102.9, 102.5, 102.8),
      mk(3, 102.7, 102.9, 102.6, 102.8),
      mk(4, 102.6, 102.8, 102.4, 102.7),
      mk(5, 102.7, 102.9, 102.5, 102.8),
      mk(6, 102.7, 102.9, 102.2, 102.8), // confirmed IDM pivot
      mk(7, 102.7, 102.9, 102.5, 102.8),
      mk(8, 102.6, 102.8, 102.4, 102.7), // second right-side confirmation
      mk(9, 102.4, 102.6, 102.19, 102.3), // later IDM sweep
      mk(10, 101.8, 102.1, 101.5, 101.9), // too late: POI already mitigated
    ];
    const confirmedPoi = {
      ...poi,
      ob: { ...poi.ob, confirmedTs: 0 },
    };
    expect(evaluateSetup1([{ tf: "M15", candles: feed }], confirmedPoi, "LONG").state)
      .toBe("INVALIDATED");
  });

  it("derives an independent IDM on each timeframe instead of reusing the HTF pivot", () => {
    const mtf = [
      mk(0, 102.9, 103, 102.7, 102.8),
      mk(1, 102.6, 102.9, 102.5, 102.6),
      mk(2, 102.7, 102.9, 102.2, 102.8), // confirmed MTF IDM
      mk(3, 102.8, 103, 102.5, 102.7),
      mk(4, 102.7, 102.9, 102.4, 102.8), // second right-side confirmation
      mk(5, 102.8, 103, 102.3, 102.9), // no MTF sweep
    ];
    const ltf = [
      mk(0, 102.9, 103, 102.7, 102.8),
      mk(1, 102.6, 102.9, 102.5, 102.6),
      mk(2, 102.7, 102.9, 102.4, 102.8), // confirmed LTF IDM
      mk(3, 102.8, 103, 102.5, 102.7),
      mk(4, 102.7, 102.9, 102.45, 102.8), // second right-side confirmation
      mk(5, 102.8, 103, 102.389, 102.7), // sweep after confirmation
      mk(6, 101.8, 102.1, 101.5, 101.9),
    ];
    const result = evaluateSetup1([
      { tf: "M15", candles: mtf },
      { tf: "M5", candles: ltf },
    ], { ...poi, inducementPrice: 100, inducementTs: 0 }, "LONG");
    expect(result.state).toBe("AWAITING_LTF_CONFIRMATION");
    expect(result.idmTf).toBe("M5");
    expect(result.idm).toBe(102.4);
    expect(result.idmTs).toBe(2);
    expect(result.sweepTs).toBe(5);
  });

  it("requires a post-pivot sweep before the subsequent POI tap", () => {
    const feed = [
      mk(0, 102.9, 103, 102.7, 102.8),
      mk(1, 102.6, 102.9, 102.5, 102.6),
      mk(2, 102.7, 102.9, 102.2, 102.8), // confirmed IDM pivot
      mk(3, 102.7, 103, 102.5, 102.8),
      mk(4, 102.8, 103, 102.4, 102.7), // second right-side confirmation
      mk(5, 102.8, 103, 102.19, 102.5), // sweep after confirmation
      mk(6, 101.8, 102.2, 101.5, 101.9), // subsequent POI tap
    ];
    const result = evaluateSetup1([{ tf: "M5", candles: feed }], { ...poi, inducementTs: 2 }, "LONG");
    expect(result.state).toBe("AWAITING_LTF_CONFIRMATION");
    expect(result.idm).toBe(102.2);
    expect(result.idmTs).toBe(2);
    expect(result.sweepTs).toBe(5);
    expect(result.poiTapTs).toBe(6);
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
