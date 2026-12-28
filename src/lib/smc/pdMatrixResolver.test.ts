import { describe, expect, it } from "vitest";
import { resolveCanonicalDealingRange } from "./pdMatrixResolver";

describe("canonical protected-level dealing range", () => {
  it("uses Protected Low as the LONG origin and Protected High as the external boundary", () => {
    expect(resolveCanonicalDealingRange("LONG", 90, 130)).toEqual({
      protectedLevel: 90, externalRange: 130, direction: "LONG",
      high: 130, low: 90, equilibrium: 110,
    });
  });

  it("uses Protected High as the SHORT origin and Protected Low as the external boundary", () => {
    expect(resolveCanonicalDealingRange("SHORT", 90, 130)).toEqual({
      protectedLevel: 130, externalRange: 90, direction: "SHORT",
      high: 130, low: 90, equilibrium: 110,
    });
  });

  it.each([
    ["missing low", "LONG", undefined, 130],
    ["missing high", "SHORT", 90, undefined],
    ["non-finite low", "LONG", Number.NaN, 130],
    ["non-finite high", "SHORT", 90, Number.POSITIVE_INFINITY],
    ["equal levels", "LONG", 100, 100],
    ["inverted levels", "SHORT", 130, 90],
  ] as const)("rejects invalid range: %s", (_name, direction, low, high) => {
    expect(resolveCanonicalDealingRange(direction, low, high)).toBeNull();
  });
});
