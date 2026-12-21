import { describe, expect, it } from "vitest";
import { resolveDealingRangeBounds, resolveObservedDealingRangeBounds } from "./institutional-dealing-range";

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


describe("resolveObservedDealingRangeBounds", () => {
  const candles = [
    { ts: 1, open: 90, high: 105, low: 88, close: 100, volume: 1 },
    { ts: 2, open: 100, high: 112, low: 95, close: 108, volume: 1 },
  ];

  it("uses real candle extremes when macro bounds are invalid", () => {
    expect(resolveObservedDealingRangeBounds(100, candles, NaN, NaN)).toEqual({
      high: 112, low: 88, source: "observed candle range",
    });
  });

  it("ignores a valid-looking macro range that excludes current price", () => {
    expect(resolveObservedDealingRangeBounds(100, candles, 130, 115)).toEqual({
      high: 112, low: 88, source: "observed candle range",
    });
  });

  it("includes a valid macro range only when it contains current price", () => {
    expect(resolveObservedDealingRangeBounds(100, candles, 120, 80)).toEqual({
      high: 120, low: 80, source: "macro dealing range",
    });
  });

  it("ignores malformed candles and returns null without usable observed bounds", () => {
    const malformed = [{ ts: 1, open: 10, high: NaN, low: 5, close: 8, volume: 1 }];
    expect(resolveObservedDealingRangeBounds(8, malformed, NaN, NaN)).toBeNull();
    expect(resolveObservedDealingRangeBounds(100, candles, NaN, NaN)).not.toBeNull();
  });

  it("returns null when current price is outside the observed candle window", () => {
    expect(resolveObservedDealingRangeBounds(125, candles, NaN, NaN)).toBeNull();
  });
});
