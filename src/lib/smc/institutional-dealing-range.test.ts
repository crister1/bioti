import { describe, expect, it } from "vitest";
import { calculateDealingRange, DealingRangeUnavailableError, resolveContinuationReentryDealingRangeBounds, resolveDealingRangeBounds, resolveObservedDealingRangeBounds, resolveProtectedExternalDealingRangeBounds, validateInducementBridge } from "./institutional-dealing-range";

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



describe("resolveProtectedExternalDealingRangeBounds", () => {
  it("anchors LONG PD from the swept protected LL to the external high", () => {
    expect(resolveProtectedExternalDealingRangeBounds(
      "LONG", 110, { price: 90 }, 140, 80,
    )).toEqual({ high: 140, low: 90, source: "protected structural range" });
  });

  it("anchors SHORT PD from the external low to the swept protected HH", () => {
    expect(resolveProtectedExternalDealingRangeBounds(
      "SHORT", 110, { price: 130 }, 140, 80,
    )).toEqual({ high: 130, low: 80, source: "protected structural range" });
  });

  it("does not fall back to an internal or unprotected range", () => {
    expect(resolveProtectedExternalDealingRangeBounds(
      "LONG", 110, undefined, 140, 80,
    )).toBeNull();
  });

  it("rejects an external range that does not contain current price", () => {
    expect(resolveProtectedExternalDealingRangeBounds(
      "SHORT", 145, { price: 130 }, 150, 80,
    )).toBeNull();
  });
});

describe("resolveContinuationReentryDealingRangeBounds", () => {
  const make = (i: number, open: number, high: number, low: number, close: number) =>
    ({ ts: i * 60_000, open, high, low, close, volume: 1 });

  it("builds a fresh LONG re-entry range from the preceding BOS through the newer continuation leg", () => {
    const candles = [
      make(0, 100, 102, 99, 101),
      make(1, 101, 103, 100, 102),
      make(2, 102, 104, 101, 103), // first confirmed swing high
      make(3, 103, 103.5, 100, 101),
      make(4, 101, 102, 98, 99),
      make(5, 99, 101, 97, 100), // swing low
      make(6, 100, 102, 99, 101),
      make(7, 101, 105, 100, 104.5), // first BOS above 104
      make(8, 104, 104.5, 101, 102),
      make(9, 102, 103, 99, 100),
      make(10, 100, 103, 98, 102), // pullback low inside new leg
      make(11, 102, 106, 101, 105), // later swing high
      make(12, 105, 105.5, 102, 104),
      make(13, 104, 104.5, 100, 101),
      make(14, 101, 107, 100, 106.5), // second BOS
      make(15, 106, 108, 103, 107),
    ];
    const result = resolveContinuationReentryDealingRangeBounds(candles, "LONG");
    expect(result).toEqual({
      high: 108,
      low: 98,
      source: "continuation re-entry range",
      startIndex: 7,
      startTs: 7 * 60_000,
      latestBosIndex: 14,
      latestBosTs: 14 * 60_000,
    });
  });

  it("mirrors the continuation range for SHORT", () => {
    const candles = [
      make(0, 100, 101, 98, 99),
      make(1, 99, 100, 97, 98),
      make(2, 98, 99, 96, 97), // first confirmed swing low
      make(3, 97, 100, 97.5, 99),
      make(4, 99, 102, 98, 101),
      make(5, 101, 103, 99, 100), // swing high
      make(6, 100, 101, 98, 99),
      make(7, 99, 100, 94, 95), // first BOS below 96
      make(8, 95, 98, 94.5, 97),
      make(9, 97, 100, 96, 99),
      make(10, 99, 101, 96, 97), // pullback high inside new leg
      make(11, 97, 98, 93, 94), // later swing low
      make(12, 94, 97, 93.5, 96),
      make(13, 96, 100, 95, 99),
      make(14, 99, 100, 91, 92), // second BOS
      make(15, 92, 96, 90, 91),
    ];
    const result = resolveContinuationReentryDealingRangeBounds(candles, "SHORT");
    expect(result).toEqual({
      high: 101,
      low: 90,
      source: "continuation re-entry range",
      startIndex: 7,
      startTs: 7 * 60_000,
      latestBosIndex: 14,
      latestBosTs: 14 * 60_000,
    });
  });

  it("does not create a re-entry range without two confirmed directional BOS events", () => {
    const candles = Array.from({ length: 16 }, (_, i) =>
      make(i, 100, 101 + (i % 2) * 0.1, 99 - (i % 2) * 0.1, 100)
    );
    expect(resolveContinuationReentryDealingRangeBounds(candles, "LONG")).toBeNull();
    expect(resolveContinuationReentryDealingRangeBounds(candles, "SHORT")).toBeNull();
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


describe("calculateDealingRange", () => {
  it("calculates equilibrium and directional OTE inside a valid positive range", () => {
    const long = calculateDealingRange(120, 80, 100, "LONG");
    expect(long.equilibrium).toBe(100);
    expect(long.oteLow).toBeCloseTo(95.28, 6);
    expect(long.oteSweet).toBeCloseTo(91.8, 6);
    expect(long.oteHigh).toBeCloseTo(88.56, 6);
    expect(long.inOTE).toBe(false);
  });

  it.each([
    [100, 100, 100],
    [90, 110, 100],
    [0, 100, 50],
    [100, 0, 50],
    [100, 80, 120],
    [NaN, 80, 90],
    [120, 80, Infinity],
  ])("rejects invalid range high=%s low=%s price=%s", (high, low, price) => {
    expect(() => calculateDealingRange(high, low, price, "LONG"))
      .toThrow(DealingRangeUnavailableError);
  });
});

describe("validateInducementBridge", () => {
  const base = (i: number, high: number, low: number) => ({
    ts: i, open: (high + low) / 2, high, low, close: (high + low) / 2, volume: 1,
  });

  it("does not reuse a wick that occurred before the selected LONG IDM pivot", () => {
    const candles = Array.from({ length: 10 }, (_, i) => base(i, 101, 99));
    candles[0] = base(0, 101, 98.7);
    candles[1] = base(1, 101, 98.9); // wick before the later pivot
    candles[2] = base(2, 101, 99.2);
    candles[4] = base(4, 101, 99.5);
    candles[5] = base(5, 101, 99.0);
    candles[6] = base(6, 101, 99.4);
    const result = validateInducementBridge(candles, 98, "LONG");
    expect(result.hasInducement).toBe(true);
    expect(result.swept).toBe(false);
  });

  it("requires a post-pivot LONG sweep beyond the instrument-scaled tolerance", () => {
    const candles = Array.from({ length: 10 }, (_, i) => base(i, 101, 99.8));
    candles[4] = base(4, 101, 99.5);
    candles[5] = base(5, 101, 99.0);
    candles[6] = base(6, 101, 99.4);
    candles[8] = base(8, 101, 98.999);
    expect(validateInducementBridge(candles, 98, "LONG").swept).toBe(true);
  });

  it("requires a post-pivot SHORT sweep beyond the instrument-scaled tolerance", () => {
    const candles = Array.from({ length: 10 }, (_, i) => base(i, 101, 99));
    candles[4] = base(4, 100.5, 99);
    candles[5] = base(5, 101, 99);
    candles[6] = base(6, 100.6, 99);
    candles[8] = base(8, 101.001, 99);
    expect(validateInducementBridge(candles, 102, "SHORT").swept).toBe(true);
  });
});
