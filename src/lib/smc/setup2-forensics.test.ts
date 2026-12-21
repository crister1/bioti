import { describe, expect, it } from "vitest";
import type { Candle } from "./types";
import { evaluateScob, evaluateSetup2, selectZoneBeforeRaid, setup2ConfirmationFollowsRaid, setup2PoiWasInvalidated } from "./institutional";
import type { SMCZone } from "./zones";

const candle = (ts: number, low: number, close: number): Candle => ({
  ts, open: 100.2, high: 101, low, close, volume: 1,
});

describe("Setup 2 pre-raid order-block selection", () => {
  it("selects the latest valid directional HTF OB confirmed before the raid, not a newer post-raid zone", () => {
    const candles: Candle[] = Array.from({ length: 5 }, (_, i) => ({
      ts: (i + 1) * 100, open: 100, high: 101, low: 99, close: 100, volume: 1,
    }));
    const zone = (displacementIndex: number, invalidated = false): SMCZone => ({
      direction: "LONG", kind: "DEMAND", high: 101, low: 99, mid: 100,
      startIndex: displacementIndex - 1, endIndex: displacementIndex - 1,
      ts: candles[displacementIndex - 1].ts, displacementIndex, brokenLevel: 100,
      structure: "BOS", fvg: { high: 101, low: 100, index: displacementIndex },
      tapped: false, invalidated, mitigated: false, sweptLiquidity: true,
      sweptCount: 1, score: 80,
    });
    const earlier = zone(1);
    const latestBeforeRaid = zone(2);
    const postRaid = zone(4);
    const invalidatedBeforeRaid = zone(3, true);

    expect(selectZoneBeforeRaid(
      [earlier, latestBeforeRaid, postRaid, invalidatedBeforeRaid],
      candles, "LONG", 300,
    )).toBe(latestBeforeRaid);
  });

  it("does not select an opposing-direction OB or a zone confirmed after the raid", () => {
    const candles: Candle[] = Array.from({ length: 3 }, (_, i) => ({
      ts: (i + 1) * 100, open: 100, high: 101, low: 99, close: 100, volume: 1,
    }));
    const shortZone: SMCZone = {
      direction: "SHORT", kind: "SUPPLY", high: 101, low: 99, mid: 100,
      startIndex: 0, endIndex: 0, ts: 100, displacementIndex: 1, brokenLevel: 100,
      structure: "BOS", fvg: { high: 101, low: 100, index: 1 },
      tapped: false, invalidated: false, mitigated: false, sweptLiquidity: true,
      sweptCount: 1, score: 80,
    };
    expect(selectZoneBeforeRaid([shortZone], candles, "LONG", 200)).toBeNull();
    expect(selectZoneBeforeRaid([shortZone], candles, "SHORT", 100)).toBeNull();
  });
});

describe("Setup 2 raid chronology", () => {
  it("binds raidTs and raidExtreme to the same first eligible raid candle", () => {
    const levels = {
      protectedLow: {
        price: 100, index: 1, ts: 5, side: "LOW" as const,
        tag: "PROTECTED_LOW" as const, idmTarget: false,
      },
      engineered: [],
    };

    const firstRaid = candle(10, 99.99, 100.1);
    const laterDeeperRaid = candle(20, 99.90, 100.1);
    const result = evaluateSetup2([firstRaid, laterDeeperRaid], [], null, levels, "LONG");

    expect(result.state).toBe("AWAITING_LTF_CHOCH");
    expect(result.raidTs).toBe(firstRaid.ts);
    expect(result.raidExtreme).toBe(firstRaid.low);
  });

  it("rejects a raid that predates the active protected-level timestamp", () => {
    const levels = {
      protectedLow: {
        price: 100, index: 10, ts: 100, side: "LOW" as const,
        tag: "PROTECTED_LOW" as const, idmTarget: false,
      },
      engineered: [],
    };

    const preLevelRaid = candle(20, 99.99, 100.1);
    const result = evaluateSetup2([preLevelRaid], [], null, levels, "LONG");

    expect(result.state).toBe("TRACKING");
    expect(result.raidTs).toBeUndefined();
    expect(result.raidExtreme).toBeUndefined();
  });

  it("accepts a raid after the active protected-level timestamp", () => {
    const levels = {
      protectedLow: {
        price: 100, index: 10, ts: 100, side: "LOW" as const,
        tag: "PROTECTED_LOW" as const, idmTarget: false,
      },
      engineered: [],
    };

    const postLevelRaid = candle(120, 99.99, 100.1);
    const result = evaluateSetup2([postLevelRaid], [], null, levels, "LONG");

    expect(result.state).toBe("AWAITING_LTF_CHOCH");
    expect(result.raidTs).toBe(postLevelRaid.ts);
    expect(result.raidExtreme).toBe(postLevelRaid.low);
    expect(result.raidCandle).toEqual(postLevelRaid);
  });

  it("rejects a confirmation that reuses a raid when the POI tap happened before that raid", () => {
    expect(setup2ConfirmationFollowsRaid(100, 500, 90)).toBe(false);
  });

  it("accepts a confirmation only when the POI is tapped after the raid and before confirmation", () => {
    expect(setup2ConfirmationFollowsRaid(100, 500, 300)).toBe(true);
    expect(setup2ConfirmationFollowsRaid(100, 500, 500)).toBe(true);
    expect(setup2ConfirmationFollowsRaid(100, 500, 501)).toBe(false);
  });

  it("invalidates a long Setup 2 only on a post-raid body close below its POI", () => {
    const candles = [
      { ts: 90, open: 100, high: 101, low: 98, close: 97, volume: 1 },
      { ts: 110, open: 100, high: 101, low: 95, close: 99, volume: 1 },
      { ts: 120, open: 99, high: 100, low: 94, close: 94.9, volume: 1 },
    ];
    expect(setup2PoiWasInvalidated(candles, 101, 95, "LONG", 100)).toBe(true);
    expect(setup2PoiWasInvalidated(candles.slice(0, 2), 101, 95, "LONG", 100)).toBe(false);
  });

  it("invalidates a short Setup 2 only on a post-raid body close above its POI", () => {
    const candles = [
      { ts: 110, open: 100, high: 105, low: 99, close: 101, volume: 1 },
    ];
    expect(setup2PoiWasInvalidated(candles, 105, 99, "SHORT", 100)).toBe(false);
    candles[0].close = 105.1;
    expect(setup2PoiWasInvalidated(candles, 105, 99, "SHORT", 100)).toBe(true);
  });

  it("retains the exact C1-C4 candles for a triggered SCOB forensic trace", () => {
    const c1: Candle = { ts: 10, open: 100.2, high: 100.5, low: 100, close: 100.2, volume: 1 };
    const c2: Candle = { ts: 20, open: 100.2, high: 101, low: 99.99, close: 100.1, volume: 1 };
    const c3: Candle = { ts: 30, open: 100.2, high: 100.8, low: 100.1, close: 100.3, volume: 1 };
    const c4: Candle = { ts: 40, open: 100.1, high: 100.5, low: 100, close: 100.2, volume: 1 };

    const result = evaluateScob([c1, c2, c3, c4], "LONG");

    expect(result.phase).toBe("TRIGGERED");
    expect(result.candle1?.ts).toBe(c1.ts);
    expect(result.candle2?.ts).toBe(c2.ts);
    expect(result.candle3?.ts).toBe(c3.ts);
    expect(result.candle4?.ts).toBe(c4.ts);
    expect(result.candle2).toEqual(c2);
    expect(result.candle3).toEqual(c3);
    expect(result.candle4).toEqual(c4);
  });

});
