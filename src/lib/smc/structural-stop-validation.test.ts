import { describe, expect, it } from "vitest";
import type { Candle, TimeframeMatrix } from "./types";
import {
  constrainStopAnchorToProtectedLevel,
  isAnchorEqualLevelTrap,
  isStopBeyondProtectedLevel,
  riskBuffer,
} from "./institutional-risk";

function candle(ts: number, high: number, low: number, close = (high + low) / 2): Candle {
  return { ts, open: close, high, low, close, volume: 1 };
}

const matrixB = { name: "B", ltf: "M5", mtf: "M15", htf: "H1" } as TimeframeMatrix;

describe("structural stop validation", () => {
  it("scales equal-level trap tolerance across FX, JPY, metals and crypto", () => {
    expect(isAnchorEqualLevelTrap([
      candle(1, 1.0801, 1.0799),
      candle(2, 1.0802, 1.07995),
    ], 1.08, "LONG")).toBe(true);

    expect(isAnchorEqualLevelTrap([
      candle(1, 150.015, 149.9),
      candle(2, 150.01, 149.8),
    ], 150, "SHORT")).toBe(true);

    expect(isAnchorEqualLevelTrap([
      candle(1, 2400.1, 2399.9),
      candle(2, 2400.15, 2399.95),
    ], 2400, "LONG")).toBe(true);

    expect(isAnchorEqualLevelTrap([
      candle(1, 60001, 59999.5),
      candle(2, 60001.5, 59999.8),
    ], 60000, "LONG")).toBe(true);

    expect(isAnchorEqualLevelTrap([
      candle(1, 60003, 60002.5),
      candle(2, 60003.5, 60002.8),
    ], 60000, "LONG")).toBe(false);
  });

  it("moves LONG and SHORT anchors beyond the matching protected swing only when needed", () => {
    expect(constrainStopAnchorToProtectedLevel("LONG", 99, 98)).toBe(98);
    expect(constrainStopAnchorToProtectedLevel("LONG", 97, 98)).toBe(97);
    expect(constrainStopAnchorToProtectedLevel("SHORT", 101, 102)).toBe(102);
    expect(constrainStopAnchorToProtectedLevel("SHORT", 103, 102)).toBe(103);
    expect(constrainStopAnchorToProtectedLevel("LONG", 99, undefined)).toBe(99);
  });

  it("validates strict stop placement beyond the protected swing symmetrically", () => {
    expect(isStopBeyondProtectedLevel("LONG", 97.9, 98)).toBe(true);
    expect(isStopBeyondProtectedLevel("LONG", 98, 98)).toBe(false);
    expect(isStopBeyondProtectedLevel("SHORT", 102.1, 102)).toBe(true);
    expect(isStopBeyondProtectedLevel("SHORT", 102, 102)).toBe(false);
    expect(isStopBeyondProtectedLevel("LONG", 97, undefined)).toBeNull();
    expect(isStopBeyondProtectedLevel("LONG", Number.NaN, 98)).toBe(false);
  });

  it("uses the matrix LTF ATR with the configured A/B buffer, regardless of MTF history", () => {
    const ltf = Array.from({ length: 20 }, (_, i) => candle(i, 101, 99, 100));
    const mtf = Array.from({ length: 20 }, (_, i) => candle(i, 104, 96, 100));
    const routed = riskBuffer(matrixB, ltf, mtf, 0.1);
    expect(routed.route).toBe(1);
    expect(routed.atrReference).toBeCloseTo(2, 6);
    expect(routed.atrTimeframe).toBe("M5");
    expect(routed.atrBuffer).toBeCloseTo(5, 6);

    const withoutMtf = riskBuffer(matrixB, ltf, [], 0.1);
    expect(withoutMtf.atrReference).toBeCloseTo(2, 6);
    expect(withoutMtf.atrTimeframe).toBe("M5");
    expect(withoutMtf.atrBuffer).toBeCloseTo(5, 6);
  });

  it("fails closed when ATR or spread cannot produce a valid positive stop buffer", () => {
    expect(() => riskBuffer(matrixB, [], [], 0.1)).toThrow(/valid positive ATR/i);
    const ltf = Array.from({ length: 20 }, (_, i) => candle(i, 101, 99, 100));
    expect(() => riskBuffer(matrixB, ltf, [], Number.NaN)).toThrow(/spread must be finite/i);
    expect(() => riskBuffer(matrixB, ltf, [], -0.1)).toThrow(/spread must be finite/i);
  });
});
