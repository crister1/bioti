import { describe, expect, it } from "vitest";
import { closestNonTouchingPrice, evaluatePendingOrderCandle, evaluatePositionCandle, resolveClosestMissMetrics, resolveEntryFibReport, resolveHtfPdReportResult, shouldMoveStopToBreakeven, summarizeTp2BeforeEntry } from "./backtest";
import type { Candle } from "./types";
import { validFibEntry } from "./fib";

const candle = (ts: number, low: number, high: number): Candle => ({
  ts, open: 100, high, low, close: 100, volume: 1,
});

describe("backtest execution lifecycle", () => {
  it("keeps directional premium/discount qualification without relative POI Fib ordering", () => {
    const range = { high: 200, low: 100 };
    // Both entries are valid in their directional PD zones regardless of POI midpoint.
    expect(validFibEntry(124, range.high, range.low, "LONG")).toBe(true);
    expect(validFibEntry(116, range.high, range.low, "LONG")).toBe(true);
    expect(validFibEntry(176, range.high, range.low, "SHORT")).toBe(true);
    expect(validFibEntry(184, range.high, range.low, "SHORT")).toBe(true);
    expect(validFibEntry(150, range.high, range.low, "LONG")).toBe(false);
    expect(validFibEntry(150, range.high, range.low, "SHORT")).toBe(false);
  });

  it("measures closest non-fill distance in percent and R with approach-side classification", () => {
    expect(resolveClosestMissMetrics("LONG", 100, 10, 102)).toEqual({ distancePct: 2, distanceR: 0.2, approach: "EXPECTED_SIDE" });
    expect(resolveClosestMissMetrics("SHORT", 100, 10, 98)).toEqual({ distancePct: 2, distanceR: 0.2, approach: "EXPECTED_SIDE" });
    expect(resolveClosestMissMetrics("LONG", 100, 10, 98).approach).toBe("OPPOSITE_SIDE");
    expect(resolveClosestMissMetrics("SHORT", 100, 10, null).approach).toBe("UNAVAILABLE");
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

  it("counts TP2-before-entry no-fills and summarizes their closest approach", () => {
    const noFill = (distancePct: number | null, distanceR: number | null, approach: "EXPECTED_SIDE" | "OPPOSITE_SIDE" | "UNAVAILABLE") => ({
      status: "NO_FILL" as const, ts: 1, direction: "LONG" as const, entry: 100, sl: 90, tp1: 105, tp: 110,
      confluenceScore: 35, confluenceModules: [], setupModel: "SETUP_1_INDUCED_OB" as const,
      poiType: "DECISIONAL" as const, htfPdQualified: true, entryFibPercent: 25, entryPdZone: "DISCOUNT" as const,
      entryPdQualified: true, htfProtectedLevel: 90, htfExternalBoundary: 130, htfEquilibrium: 110,
      htfPdResult: "NO FILL" as const, poiHigh: 102, poiLow: 98, ltfConfirmation: "CHOCH" as const,
      closestMissPrice: 102, closestMissDistance: 2, closestMissTs: 2,
      closestMissDistancePct: distancePct, closestMissDistanceR: distanceR, closestMissApproach: approach,
      noFillReason: "TP2_BEFORE_ENTRY" as const,
    });
    const result = summarizeTp2BeforeEntry([
      noFill(2, 0.2, "EXPECTED_SIDE"),
      noFill(4, 0.4, "EXPECTED_SIDE"),
      noFill(8, 0.8, "OPPOSITE_SIDE"),
      { ...noFill(1, 0.1, "EXPECTED_SIDE"), noFillReason: "SL_BEFORE_ENTRY" as const },
    ]);
    expect(result).toEqual({
      count: 3, withClosestMiss: 3, expectedSideCount: 2, oppositeSideCount: 1,
      medianClosestMissDistancePct: 4, medianClosestMissDistanceR: 0.4,
    });
  });

  it("resolves an open position at SL when a candle spans both SL and TP", () => {
    expect(evaluatePositionCandle(candle(1, 89, 111), "LONG", 90, 105, 110, true))
      .toEqual({ exitReason: "SL", exit: 90, tp1Touched: true });
  });

  it("closes a fast-timeframe position at TP1", () => {
    expect(evaluatePositionCandle(candle(2, 99, 106), "LONG", 90, 105, 110, true))
      .toEqual({ exitReason: "TP1", exit: 105, tp1Touched: true });
  });

  it("keeps a slower-timeframe position open after TP1 until TP2", () => {
    expect(evaluatePositionCandle(candle(2, 99, 106), "LONG", 90, 105, 110, false)).toBeNull();
    expect(evaluatePositionCandle(candle(3, 99, 111), "LONG", 90, 105, 110, false))
      .toEqual({ exitReason: "TP2", exit: 110, tp1Touched: true });
  });

  it("mirrors pending and exit checks for short positions", () => {
    expect(evaluatePendingOrderCandle(candle(1, 99, 101), "SHORT", 100, 110, 95, 90, true)).toBe("FILLED");
    expect(evaluatePositionCandle(candle(2, 89, 101), "SHORT", 110, 95, 90, true))
      .toEqual({ exitReason: "TP1", exit: 95, tp1Touched: true });
  });

  it("arms breakeven at +1R only when TP1 has not been reached", () => {
    expect(shouldMoveStopToBreakeven(candle(1, 99, 111), "LONG", 100, 10, 115)).toBe(true);
    expect(shouldMoveStopToBreakeven(candle(2, 99, 116), "LONG", 100, 10, 115)).toBe(false);
    expect(shouldMoveStopToBreakeven(candle(3, 89, 101), "SHORT", 100, 10, 85)).toBe(true);
    expect(shouldMoveStopToBreakeven(candle(4, 84, 101), "SHORT", 100, 10, 85)).toBe(false);
  });
});
