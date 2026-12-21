import { describe, expect, it } from "vitest";
import type { Candle } from "./types";
import { evaluateScob, evaluateSetup2 } from "./institutional";

const candle = (ts: number, low: number, close: number): Candle => ({
  ts, open: 100.2, high: 101, low, close, volume: 1,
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
