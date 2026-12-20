import { describe, expect, it } from "vitest";
import type { Candle } from "./types";
import { evaluateSetup2 } from "./institutional";

const candle = (ts: number, low: number, close: number): Candle => ({
  ts, open: 100.2, high: 101, low, close, volume: 1,
});

describe("Setup 2 forensic reproductions (diagnostic only)", () => {
  it("shows that raidTs can identify the first raid while raidExtreme comes from a later raid", () => {
    const levels = {
      protectedLow: {
        price: 100, index: 1, ts: 50, side: "LOW" as const,
        tag: "PROTECTED_LOW" as const, idmTarget: false,
      },
      engineered: [],
    };

    const firstRaid = candle(10, 99.99, 100.1);
    const laterDeeperRaid = candle(20, 99.90, 100.1);
    const result = evaluateSetup2([firstRaid, laterDeeperRaid], [], null, levels, "LONG");

    expect(result.state).toBe("AWAITING_LTF_CHOCH");
    expect(result.raidTs).toBe(firstRaid.ts);
    expect(result.raidExtreme).toBe(laterDeeperRaid.low);
    // This deliberately documents the mismatch; it is not an assertion of desired behaviour.
    expect(result.raidTs).not.toBe(20);
  });

  it("shows that a raid older than the active protected-level timestamp is still accepted", () => {
    const levels = {
      protectedLow: {
        price: 100, index: 10, ts: 100, side: "LOW" as const,
        tag: "PROTECTED_LOW" as const, idmTarget: false,
      },
      engineered: [],
    };

    const preLevelRaid = candle(20, 99.99, 100.1);
    const result = evaluateSetup2([preLevelRaid], [], null, levels, "LONG");

    expect(result.state).toBe("AWAITING_LTF_CHOCH");
    expect(result.raidTs).toBe(20);
    // Diagnostic: the selected raid predates the protected level (ts=100).
    expect(result.raidTs!).toBeLessThan(levels.protectedLow.ts);
  });
});
