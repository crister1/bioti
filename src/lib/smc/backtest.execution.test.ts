import { describe, expect, it } from "vitest";
import { evaluatePendingOrderCandle, evaluatePositionCandle, shouldMoveStopToBreakeven } from "./backtest";
import type { Candle } from "./types";

const candle = (ts: number, low: number, high: number): Candle => ({
  ts, open: 100, high, low, close: 100, volume: 1,
});

describe("backtest execution lifecycle", () => {
  it("keeps an untouched pending limit active regardless of candle count", () => {
    const quiet = candle(1, 101, 104);
    expect(evaluatePendingOrderCandle(quiet, "LONG", 100, 90, 105, 110, true)).toBe("PENDING");
    expect(evaluatePendingOrderCandle(candle(999, 102, 104), "LONG", 100, 90, 105, 110, true)).toBe("PENDING");
  });

  it("fills a pending order when price eventually reaches its entry", () => {
    expect(evaluatePendingOrderCandle(candle(500, 99, 103), "LONG", 100, 90, 105, 110, true)).toBe("FILLED");
  });

  it("cancels a pending order if stop or final target is reached before entry", () => {
    expect(evaluatePendingOrderCandle(candle(2, 89, 99), "LONG", 100, 90, 105, 110, true)).toBe("INVALID");
    expect(evaluatePendingOrderCandle(candle(3, 111, 115), "LONG", 100, 90, 105, 110, true)).toBe("INVALID");
  });

  it("resolves an open position at SL when a candle spans both SL and TP", () => {
    expect(evaluatePositionCandle(candle(1, 89, 111), "LONG", 90, 105, 110, true))
      .toEqual({ exitReason:"SL", exit:90, tp1Touched:true });
  });

  it("closes a fast-timeframe position at TP1", () => {
    expect(evaluatePositionCandle(candle(2, 99, 106), "LONG", 90, 105, 110, true))
      .toEqual({ exitReason:"TP1", exit:105, tp1Touched:true });
  });

  it("keeps a slower-timeframe position open after TP1 until TP2", () => {
    expect(evaluatePositionCandle(candle(2, 99, 106), "LONG", 90, 105, 110, false)).toBeNull();
    expect(evaluatePositionCandle(candle(3, 99, 111), "LONG", 90, 105, 110, false))
      .toEqual({ exitReason:"TP2", exit:110, tp1Touched:true });
  });

  it("mirrors pending and exit checks for short positions", () => {
    expect(evaluatePendingOrderCandle(candle(1, 99, 101), "SHORT", 100, 110, 95, 90, true)).toBe("FILLED");
    expect(evaluatePositionCandle(candle(2, 89, 101), "SHORT", 110, 95, 90, true))
      .toEqual({ exitReason:"TP1", exit:95, tp1Touched:true });
  });
});
