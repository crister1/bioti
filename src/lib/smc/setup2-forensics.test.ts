import { describe, expect, it } from "vitest";
import type { Candle } from "./types";
import { evaluateSetup2 } from "./institutional";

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
  });
});
