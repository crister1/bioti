import { describe, expect, it } from "vitest";
import { replayPrimaryObFirstTouch } from "./primary-ob-replay";
import type { Candle } from "./types";

const candle = (ts: number, high: number, low: number): Candle => ({
  ts, open: 100, high, low, close: 100, volume: 1,
});

const base = {
  direction: "LONG" as const,
  entry: 100,
  sl: 90,
  tp1: 110,
  tp2: 120,
  tapTs: 1,
};

describe("replayPrimaryObFirstTouch", () => {
  it("fills from the engine-confirmed tap and resolves TP2 without LTF confirmation input", () => {
    const result = replayPrimaryObFirstTouch({
      ...base,
      candles: [candle(1, 105, 98), candle(2, 121, 99)],
    });
    expect(result.status).toBe("FILLED");
    expect(result.outcome).toBe("TP2");
    expect(result.tp1Touched).toBe(true);
    expect(result.resolvedTs).toBe(2);
    expect(result.rr).toBe(2);
  });

  it("resolves an ambiguous stop/target candle conservatively as SL", () => {
    const result = replayPrimaryObFirstTouch({
      ...base,
      candles: [candle(1, 121, 89)],
    });
    expect(result.outcome).toBe("SL");
    expect(result.rr).toBe(-1);
  });

  it("arms breakeven after +1R before TP1 and applies it from the next candle", () => {
    const result = replayPrimaryObFirstTouch({
      ...base,
      tp1: 115,
      candles: [candle(1, 111, 100), candle(2, 108, 99)],
    });
    expect(result.outcome).toBe("BREAKEVEN");
    expect(result.breakevenMoved).toBe(true);
    expect(result.rr).toBe(1.1);
  });

  it("does not claim a fill if the exact tap candle is absent", () => {
    const result = replayPrimaryObFirstTouch({
      ...base,
      candles: [candle(2, 121, 99)],
    });
    expect(result.status).toBe("NO_TAP_CANDLE");
    expect(result.outcome).toBe("OPEN");
  });
});
