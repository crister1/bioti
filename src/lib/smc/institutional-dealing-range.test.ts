import { describe, expect, it } from "vitest";
import { calculateDealingRange, DealingRangeUnavailableError, resolveDealingRangeBounds, resolveObservedDealingRangeBounds, resolveMatrixHtfDealingRange, validateInducementBridge } from "./institutional-dealing-range";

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


describe("matrix-native HTF dealing range", () => {
  const mk = (ts: number, high: number, low: number) => ({
    ts, open: (high + low) / 2, high, low, close: (high + low) / 2, volume: 1,
  });

  it("resolves each matrix from its own HTF protected pair, not a shared MTF range", () => {
    const matrixA30m = Array.from({ length: 40 }, (_, i) => mk(i + 1, 115, 85));
    const matrixB1h = Array.from({ length: 40 }, (_, i) => mk(i + 1, 215, 185));
    const rangeA = resolveMatrixHtfDealingRange(
      "LONG", 100, matrixA30m,
      { price: 110, index: 20, ts: 21 }, { price: 90, index: 10, ts: 11 },
      130, 70,
    );
    const rangeB = resolveMatrixHtfDealingRange(
      "LONG", 200, matrixB1h,
      { price: 210, index: 20, ts: 21 }, { price: 190, index: 10, ts: 11 },
      230, 170,
    );
    expect(rangeA).toEqual({ high: 110, low: 90, source: "protected structural range" });
    expect(rangeB).toEqual({ high: 210, low: 190, source: "protected structural range" });
  });

  it("falls back only to the supplied matrix HTF candles when no protected pair exists", () => {
    const matrixC4h = Array.from({ length: 40 }, (_, i) => mk(i + 1, 420, 380));
    const range = resolveMatrixHtfDealingRange(
      "LONG", 400, matrixC4h, undefined, undefined, NaN, NaN,
    );
    expect(range).toEqual({ high: 420, low: 380, source: "observed candle range" });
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
