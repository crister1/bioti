import { describe, expect, it } from "vitest";
import { backtestPoiIdentity, closestNonTouchingPrice, evaluatePendingOrderCandle, evaluatePositionCandle, resolveClosestMissMetrics, institutionalObEntryPrice, isValidInstitutionalOb, resolveEntryFibReport, resolveHtfPdReportResult, shouldMoveStopToBreakeven } from "./backtest";
import type { Candle } from "./types";
import { validFibEntry } from "./fib";

const candle = (ts: number, low: number, high: number): Candle => ({
  ts, open: 100, high, low, close: 100, volume: 1,
});

describe("backtest execution lifecycle", () => {
  it("deduplicates the same originating POI even when recalculated bounds drift", () => {
    expect(backtestPoiIdentity("LONG", 123456, 105, 100))
      .toBe(backtestPoiIdentity("LONG", 123456, 105.2, 100.1));
    expect(backtestPoiIdentity("SHORT", 123456, 105, 100))
      .not.toBe(backtestPoiIdentity("LONG", 123456, 105, 100));
    expect(backtestPoiIdentity("LONG", 123456, 105, 100))
      .not.toBe(backtestPoiIdentity("LONG", 123457, 105, 100));
  });

  it("keeps directional premium/discount qualification without relative POI Fib ordering", () => {
    const range = { high: 200, low: 100 };
    // Both entries are valid in their directional PD zones regardless of POI midpoint.
    expect(validFibEntry(124, range.high, range.low, "LONG")).toBe(true);
    expect(validFibEntry(116, range.high, range.low, "LONG")).toBe(true);
    expect(validFibEntry(176, range.high, range.low, "SHORT")).toBe(true);
    expect(validFibEntry(184, range.high, range.low, "SHORT")).toBe(true);
    expect(validFibEntry(150, range.high, range.low, "LONG")).toBe(false);
    expect(validFibEntry(150, range.high, range.low, "SHORT")).toBe(false);
    // Directional-zone membership must also remain inside the actual dealing range.
    expect(validFibEntry(201, range.high, range.low, "SHORT")).toBe(false);
    expect(validFibEntry(99, range.high, range.low, "LONG")).toBe(false);
    expect(validFibEntry(100, range.high, range.low, "LONG")).toBe(true);
    expect(validFibEntry(200, range.high, range.low, "SHORT")).toBe(true);
  });

  it("measures closest non-fill distance in percent and R with approach-side classification", () => {
    expect(resolveClosestMissMetrics("LONG", 100, 10, 102)).toEqual({ distancePct: 2, distanceR: 0.2, approach: "EXPECTED_SIDE" });
    expect(resolveClosestMissMetrics("SHORT", 100, 10, 98)).toEqual({ distancePct: 2, distanceR: 0.2, approach: "EXPECTED_SIDE" });
    expect(resolveClosestMissMetrics("LONG", 100, 10, 98).approach).toBe("OPPOSITE_SIDE");
    expect(resolveClosestMissMetrics("SHORT", 100, 10, null).approach).toBe("UNAVAILABLE");
    // The same captured metrics are used by filled and no-fill trade-report rows.
    expect(resolveClosestMissMetrics("LONG", 200, 20, 204)).toEqual({
      distancePct: 2, distanceR: 0.2, approach: "EXPECTED_SIDE",
    });
  });

  it("uses OB High for LONG entries and OB Low for SHORT entries", () => {
    const ob = { high: 50600, low: 50400, mid: 50500, ts: 123456, direction: "LONG" as const };
    expect(institutionalObEntryPrice(ob, "LONG")).toBe(50600);
    expect(institutionalObEntryPrice({ ...ob, direction: "SHORT" }, "SHORT")).toBe(50400);
  });

  it("rejects missing, zero-bound, inverted, and inconsistent institutional primary OBs", () => {
    const valid = { high: 50600, low: 50400, mid: 50500, ts: 123456, direction: "SHORT" as const };
    expect(isValidInstitutionalOb(valid, "SHORT")).toBe(true);
    expect(isValidInstitutionalOb({ ...valid, high: 0, low: 0, mid: 0 }, "SHORT")).toBe(false);
    expect(isValidInstitutionalOb({ ...valid, high: 50400, low: 50600 }, "SHORT")).toBe(false);
    expect(isValidInstitutionalOb({ ...valid, mid: 50450 }, "SHORT")).toBe(false);
    expect(isValidInstitutionalOb(valid, "LONG")).toBe(false);
    expect(isValidInstitutionalOb(null, "SHORT")).toBe(false);
  });

  it("marks Fib unavailable when the captured HTF equilibrium is invalid", () => {
    expect(resolveEntryFibReport(50500, "SHORT", { high: 50694.62, low: 49150, equilibrium: 0 })).toEqual({
      entryFibPercent: null, entryPdZone: "UNAVAILABLE", entryPdQualified: null,
    });
  });

  it("reports Entry Fib from the actual execution price, not the POI midpoint", () => {
    const range = { high: 200, low: 100, equilibrium: 150 };
    expect(resolveEntryFibReport(125, "LONG", range)).toEqual({
      entryFibPercent: 25, entryPdZone: "DISCOUNT", entryPdQualified: true,
    });
    expect(resolveEntryFibReport(175, "SHORT", range)).toEqual({
      entryFibPercent: 75, entryPdZone: "PREMIUM", entryPdQualified: true,
    });
    expect(resolveEntryFibReport(150, "LONG", range)).toEqual({
      entryFibPercent: 50, entryPdZone: "EQUILIBRIUM", entryPdQualified: false,
    });
    expect(resolveEntryFibReport(175, "LONG", range).entryPdQualified).toBe(false);
  });

  it("marks Entry Fib unavailable when the canonical HTF range is missing or invalid", () => {
    expect(resolveEntryFibReport(125, "LONG", null)).toEqual({
      entryFibPercent: null, entryPdZone: "UNAVAILABLE", entryPdQualified: null,
    });
    expect(resolveEntryFibReport(125, "LONG", { high: 100, low: 100, equilibrium: 100 }).entryPdQualified).toBeNull();
  });

  it("reports the counterfactual HTF PD outcome for Decisional setups only", () => {
    expect(resolveHtfPdReportResult("DECISIONAL", true, "WIN")).toBe("WIN");
    expect(resolveHtfPdReportResult("DECISIONAL", true, "LOSS")).toBe("LOSS");
    expect(resolveHtfPdReportResult("DECISIONAL", true)).toBe("NO FILL");
    expect(resolveHtfPdReportResult("DECISIONAL", false)).toBe("NOT QUALIFIED");
    expect(resolveHtfPdReportResult("DECISIONAL", null)).toBe("N/A");
    expect(resolveHtfPdReportResult("EXTREME", true, "WIN")).toBe("WIN");
  });

  it("keeps an untouched pending limit active regardless of candle count", () => {
    expect(evaluatePendingOrderCandle(candle(1, 101, 104), "LONG", 100, 90, 105, 110, true)).toBe("PENDING");
    expect(evaluatePendingOrderCandle(candle(999, 102, 104), "LONG", 100, 90, 105, 110, true)).toBe("PENDING");
  });

  it("does not invalidate a pending order when TP1 prints first (fast or slow timeframe)", () => {
    const tp1BeforeEntry = candle(2, 101, 106);
    expect(evaluatePendingOrderCandle(tp1BeforeEntry, "LONG", 100, 90, 105, 110, true)).toBe("PENDING");
    expect(evaluatePendingOrderCandle(tp1BeforeEntry, "LONG", 100, 90, 105, 110, false)).toBe("PENDING");
    expect(evaluatePendingOrderCandle(candle(3, 94, 99), "SHORT", 100, 110, 95, 90, true)).toBe("PENDING");
  });

  it("records the nearest edge of a candle that misses the OB entry, including gap-through candles", () => {
    expect(closestNonTouchingPrice(candle(1, 102, 105), 100)).toBe(102);
    expect(closestNonTouchingPrice(candle(2, 95, 98), 100)).toBe(98);
    expect(closestNonTouchingPrice(candle(3, 98, 102), 100)).toBeNull();
  });

  it("classifies SL before entry as an unfilled order, not a trade loss", () => {
    expect(evaluatePendingOrderCandle(candle(2, 89, 99), "LONG", 100, 90, 105, 110, true)).toBe("SL_BEFORE_ENTRY");
    expect(evaluatePendingOrderCandle(candle(2, 101, 111), "SHORT", 100, 110, 95, 90, true)).toBe("SL_BEFORE_ENTRY");
  });

  it("invalidates a pending order only when TP2 prints before entry", () => {
    expect(evaluatePendingOrderCandle(candle(3, 111, 115), "LONG", 100, 90, 105, 110, true)).toBe("TP2_BEFORE_ENTRY");
    expect(evaluatePendingOrderCandle(candle(3, 85, 89), "SHORT", 100, 110, 95, 90, false)).toBe("TP2_BEFORE_ENTRY");
  });

  it("fills when entry is touched, even if the same candle also spans an invalidation level", () => {
    expect(evaluatePendingOrderCandle(candle(4, 89, 111), "LONG", 100, 90, 105, 110, true)).toBe("FILLED");
  });

  it("resolves an open position at SL when a candle spans both SL and TP", () => {
    expect(evaluatePositionCandle(candle(1, 89, 111), "LONG", 90, 105, 110, true))
      .toEqual({ exitReason: "SL", exit: 90, tp1Touched: true });
  });

  it("keeps a fast-timeframe position open after TP1 and resolves it at TP2", () => {
    expect(evaluatePositionCandle(candle(2, 99, 106), "LONG", 90, 105, 110, true)).toBeNull();
    expect(evaluatePositionCandle(candle(3, 99, 111), "LONG", 90, 105, 110, true))
      .toEqual({ exitReason: "TP2", exit: 110, tp1Touched: true });
  });

  it("counts TP2 when one candle reaches both TP1 and TP2", () => {
    expect(evaluatePositionCandle(candle(2, 99, 112), "LONG", 90, 105, 110, true))
      .toEqual({ exitReason: "TP2", exit: 110, tp1Touched: true });
  });

  it("keeps a slower-timeframe position open after TP1 until TP2", () => {
    expect(evaluatePositionCandle(candle(2, 99, 106), "LONG", 90, 105, 110, false)).toBeNull();
    expect(evaluatePositionCandle(candle(3, 99, 111), "LONG", 90, 105, 110, false))
      .toEqual({ exitReason: "TP2", exit: 110, tp1Touched: true });
  });

  it("mirrors pending and exit checks for short positions", () => {
    expect(evaluatePendingOrderCandle(candle(1, 99, 101), "SHORT", 100, 110, 95, 90, true)).toBe("FILLED");
    expect(evaluatePositionCandle(candle(2, 89, 101), "SHORT", 110, 95, 90, true))
      .toEqual({ exitReason: "TP2", exit: 90, tp1Touched: true });
  });

  it("arms breakeven at +1R only when TP1 has not been reached", () => {
    expect(shouldMoveStopToBreakeven(candle(1, 99, 111), "LONG", 100, 10, 115)).toBe(true);
    expect(shouldMoveStopToBreakeven(candle(2, 99, 116), "LONG", 100, 10, 115)).toBe(false);
    expect(shouldMoveStopToBreakeven(candle(3, 89, 101), "SHORT", 100, 10, 85)).toBe(true);
    expect(shouldMoveStopToBreakeven(candle(4, 84, 101), "SHORT", 100, 10, 85)).toBe(false);
  });
});

describe("pending LTF execution OB invalidation", () => {
  it("cancels a LONG pending order when a closed candle invalidates the OB distal boundary", () => {
    const invalidation = { ...candle(5, 93, 99), close: 94 };
    expect(evaluatePendingOrderCandle(invalidation, "LONG", 100, 90, 110, 120, false, 105, 95))
      .toBe("EXECUTION_OB_INVALIDATED");
  });

  it("cancels a SHORT pending order when a closed candle invalidates the OB distal boundary", () => {
    const invalidation = { ...candle(6, 106, 109), close: 106 };
    expect(evaluatePendingOrderCandle(invalidation, "SHORT", 100, 110, 90, 80, false, 105, 95))
      .toBe("EXECUTION_OB_INVALIDATED");
  });

  it("keeps entry-touch priority when the same OHLC candle spans entry and the invalidation boundary", () => {
    const ambiguous = { ...candle(7, 90, 110), close: 94 };
    expect(evaluatePendingOrderCandle(ambiguous, "LONG", 100, 85, 110, 120, false, 105, 95))
      .toBe("FILLED");
  });
});
