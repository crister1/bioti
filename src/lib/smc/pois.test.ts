import { describe, expect, it } from "vitest";
import type { Candle } from "./types";
import type { StructuralLevel } from "./institutional";
import type { SMCZone } from "./zones";
import { selectProtectedPOIZone } from "./pois";

const mk = (ts: number, open: number, high: number, low: number, close: number): Candle => ({
  ts, open, high, low, close, volume: 100,
});

const protectedLow: StructuralLevel = {
  price: 100, index: 2, ts: 20, side: "LOW", tag: "PROTECTED_LOW",
  idmTarget: false, sweptLevel: 99, sweepIndex: 2,
};

function makeZone(overrides: Partial<SMCZone> = {}): SMCZone {
  return {
    direction: "LONG", kind: "DEMAND",
    high: 102, low: 99, mid: 101,
    startIndex: 0, endIndex: 0, ts: 20,
    displacementIndex: 2, brokenLevel: 103, structure: "BOS",
    fvg: { high: 104, low: 103, index: 3 },
    mitigated: false, sweptLiquidity: true, sweptCount: 1, score: 80,
    ...overrides,
  };
}

describe("Canonical protected primary POI", () => {
  it("selects only an OB that physically contains the canonical Protected Low", () => {
    const candles = [mk(10, 101, 102, 99, 101.5), mk(20, 101, 103, 100, 102)];
    const anchored = makeZone();
    const unrelated = makeZone({ low: 102, high: 104, ts: 18, score: 100 });
    expect(selectProtectedPOIZone(candles, [unrelated, anchored], "LONG", protectedLow)).toBe(anchored);
  });

  it("mirrors the protected-price containment rule for a SHORT Protected High", () => {
    const high: StructuralLevel = {
      price: 100, index: 2, ts: 20, side: "HIGH", tag: "PROTECTED_HIGH",
      idmTarget: false, sweptLevel: 101, sweepIndex: 2,
    };
    const candles = [mk(10, 99, 101, 98, 99), mk(20, 99, 100, 97, 98)];
    const anchored = makeZone({ direction: "SHORT", kind: "SUPPLY", high: 101, low: 98 });
    expect(selectProtectedPOIZone(candles, [anchored], "SHORT", high)).toBe(anchored);
  });

  it("retains a wick-mitigated primary POI while Rule 6 remains respected", () => {
    const candles = [
      mk(10, 101, 102, 100, 101.5),
      mk(20, 101.5, 103, 101, 102.5),
      mk(30, 102.5, 105, 102, 104),
      mk(40, 102, 103, 99.5, 101.2), // wick overlaps the OB; close remains above mean 101
    ];
    const tapped = makeZone({ mitigated: true, mitigatedIndex: 3, score: 65 });
    expect(selectProtectedPOIZone(candles, [tapped], "LONG", protectedLow)).toBe(tapped);
  });

  it("rejects a mitigated POI only after a body close through its mean threshold", () => {
    const candles = [
      mk(10, 101, 102, 100, 101.5),
      mk(20, 101.5, 103, 101, 102.5),
      mk(30, 102.5, 105, 102, 104),
      mk(40, 101, 102, 99.5, 100.8), // body close below mean 101
    ];
    const invalidated = makeZone({ mitigated: true, mitigatedIndex: 3 });
    expect(selectProtectedPOIZone(candles, [invalidated], "LONG", protectedLow)).toBeNull();
  });
});
