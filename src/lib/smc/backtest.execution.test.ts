import { describe, expect, it } from "vitest";
import { findLimitFill, resolveFilledExecution } from "./backtest";
import type { Candle } from "./types";

const candle = (ts: number, low: number, high: number, close = 100): Candle => ({
  ts, open: 100, high, low, close, volume: 1,
});

describe("backtest execution accounting", () => {
  it("does not create a trade when price reaches TP without filling the limit", () => {
    const candles = [candle(1, 101, 111), candle(2, 102, 112)];
    expect(findLimitFill(candles, 0, 2, "LONG", 100, 90, 105, 110, true)).toBe(-1);
  });

  it("treats a stop before entry as an unfilled setup, not an executed loss", () => {
    const candles = [candle(1, 89, 99), candle(2, 95, 101)];
    expect(findLimitFill(candles, 0, 2, "LONG", 100, 90, 105, 110, true)).toBe(-1);
  });

  it("accepts a real limit fill before a later target run", () => {
    const candles = [candle(1, 99, 102), candle(2, 100, 111)];
    expect(findLimitFill(candles, 0, 2, "LONG", 100, 90, 105, 110, true)).toBe(0);
  });

  it("does not count a target printed on the fill candle as an immediate win", () => {
    const candles = [candle(1, 99, 111), candle(2, 99, 106)];
    const result = resolveFilledExecution(candles, 0, 5, "LONG", 90, 105, 110, true);
    expect(result).toMatchObject({ exitReason: "TP1", exit: 105, exitIdx: 1, tp1Touched: true });
  });

  it("records SL when the entry candle also spans the stop, even if it spans TP", () => {
    const candles = [candle(1, 89, 111), candle(2, 99, 106)];
    const result = resolveFilledExecution(candles, 0, 5, "LONG", 90, 105, 110, true);
    expect(result).toMatchObject({ exitReason: "SL", exit: 90, exitIdx: 0, tp1Touched: false });
  });

  it("resolves a later candle spanning SL and TP conservatively as SL", () => {
    const candles = [candle(1, 99, 101), candle(2, 89, 111)];
    const result = resolveFilledExecution(candles, 0, 5, "LONG", 90, 105, 110, true);
    expect(result.exitReason).toBe("SL");
  });

  it("keeps TP1 touch information when a slower trade later stops out", () => {
    const candles = [candle(1, 99, 101), candle(2, 99, 106), candle(3, 89, 102)];
    const result = resolveFilledExecution(candles, 0, 5, "LONG", 90, 105, 110, false);
    expect(result).toMatchObject({ exitReason: "SL", tp1Touched: true, exitIdx: 2 });
  });

  it("closes a positive-R position at the holding-window close instead of resolving future TP", () => {
    const candles = [candle(1, 99, 101, 100), candle(2, 99, 103, 102), candle(3, 99, 111, 110)];
    const result = resolveFilledExecution(candles, 0, 2, "LONG", 90, 105, 110, true);
    expect(result).toMatchObject({ exitReason: "TIMEOUT", exit: 102, exitTs: 2, exitIdx: 1 });
  });

  it("closes a negative-R position at the holding-window close", () => {
    const candles = [candle(1, 99, 101, 100), candle(2, 95, 99, 96), candle(3, 89, 91, 90)];
    const result = resolveFilledExecution(candles, 0, 2, "LONG", 90, 105, 110, true);
    expect(result).toMatchObject({ exitReason: "TIMEOUT", exit: 96, exitTs: 2, exitIdx: 1 });
  });

  it("mirrors stop and target checks for short positions", () => {
    const candles = [candle(1, 99, 101), candle(2, 94, 101)];
    const result = resolveFilledExecution(candles, 0, 5, "SHORT", 110, 95, 90, true);
    expect(result).toMatchObject({ exitReason: "TP1", exit: 95, exitIdx: 1 });
  });

  it("does not scan beyond the dataset when the holding window is longer", () => {
    const candles = [candle(1, 99, 101, 100), candle(2, 99, 103, 102)];
    const result = resolveFilledExecution(candles, 0, 60, "LONG", 90, 105, 110, true);
    expect(result).toMatchObject({ exitReason: "TIMEOUT", exit: 102, exitIdx: 1 });
  });
});
