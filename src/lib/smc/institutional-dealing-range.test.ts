import { describe, expect, it } from "vitest";
import { resolveDealingRangeBounds } from "./institutional-dealing-range";

describe("resolveDealingRangeBounds", () => {
  const high = { price: 120, index: 20, ts: 2000 };
  const low = { price: 80, index: 10, ts: 1000 };

  it("uses a chronologically coherent protected range for LONG", () => {
    expect(resolveDealingRangeBounds("LONG", 100, high, low, 130, 70)).toEqual({
      high: 120, low: 80, source: "protected structural range",
    });
  });

  it("uses a chronologically coherent protected range for SHORT", () => {
    const shortHigh = { price: 120, index: 10, ts: 1000 };
    const shortLow = { price: 80, index: 20, ts: 2000 };
    expect(resolveDealingRangeBounds("SHORT", 100, shortHigh, shortLow, 130, 70)).toEqual({
      high: 120, low: 80, source: "protected structural range",
    });
  });

  it("rejects unrelated or incorrectly ordered protected pivots", () => {
    expect(resolveDealingRangeBounds("LONG", 100, { ...high, index: 8, ts: 800 }, low, 130, 70))
      .toEqual({ high: 130, low: 70, source: "macro dealing range" });
  });

  it("rejects protected ranges that do not contain current price", () => {
    expect(resolveDealingRangeBounds("LONG", 125, high, low, 140, 70))
      .toEqual({ high: 140, low: 70, source: "macro dealing range" });
  });

  it("returns null rather than inventing bounds when neither range is valid", () => {
    expect(resolveDealingRangeBounds("LONG", 100, undefined, undefined, 90, 110)).toBeNull();
  });
});
