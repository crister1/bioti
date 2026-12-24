import { describe, expect, it } from "vitest";
import type { Candle } from "./types";
import { validateExternalProtectedLevels } from "./external-liquidity";

const base = (ts: number): Candle => ({
  ts, open: 100, high: 105, low: 98, close: 100, volume: 1,
});

describe("protected swing state machine", () => {
  it("promotes a swept swing low only after a later body close above the intervening swing high", () => {
    const candles = Array.from({ length: 14 }, (_, i) => base(i));
    candles[2] = { ...candles[2], low: 95, high: 103 };
    candles[5] = { ...candles[5], low: 100, high: 110 };
    candles[8] = { ...candles[8], low: 90, high: 102 };
    candles[11] = { ...candles[11], open: 108, close: 111, high: 112, low: 107 };

    const levels = validateExternalProtectedLevels(candles);
    expect(levels.protectedLow).toMatchObject({
      price: 90, index: 8, side: "LOW", tag: "PROTECTED_LOW", bosTs: 11,
    });
  });

  it("promotes a swept swing high only after a later body close below the intervening swing low", () => {
    const candles = Array.from({ length: 14 }, (_, i) => ({
      ...base(i), high: 108, low: 95,
    }));
    candles[2] = { ...candles[2], high: 110, low: 98 };
    candles[5] = { ...candles[5], high: 100, low: 90 };
    candles[8] = { ...candles[8], high: 115, low: 98 };
    candles[11] = { ...candles[11], open: 92, close: 89, high: 93, low: 88 };

    const levels = validateExternalProtectedLevels(candles);
    expect(levels.protectedHigh).toMatchObject({
      price: 115, index: 8, side: "HIGH", tag: "PROTECTED_HIGH", bosTs: 11,
    });
  });

  it("refreshes the active protected low to the lowest low between consecutive bullish BOS events", () => {
    const candles = Array.from({ length: 20 }, (_, i) => base(i));
    candles[3] = { ...candles[3], high: 110 };
    candles[6] = { ...candles[6], open: 109, high: 112, low: 100, close: 111 };
    candles[10] = { ...candles[10], low: 90, high: 102 };
    candles[13] = { ...candles[13], high: 115 };
    candles[16] = { ...candles[16], open: 114, high: 117, low: 100, close: 116 };

    const levels = validateExternalProtectedLevels(candles);
    expect(levels.protectedLow).toMatchObject({
      price: 90, index: 10, side: "LOW", tag: "PROTECTED_LOW", bosTs: 16,
    });
    expect(levels.engineered.some((level) => level.index === 10)).toBe(false);
  });

  it("keeps an unsatisfied sweep as weak liquidity instead of protected structure", () => {
    const candles = Array.from({ length: 14 }, (_, i) => base(i));
    candles[2] = { ...candles[2], low: 95, high: 103 };
    candles[5] = { ...candles[5], low: 100, high: 110 };
    candles[8] = { ...candles[8], low: 90, high: 102 };

    const levels = validateExternalProtectedLevels(candles);
    expect(levels.protectedLow).toBeUndefined();
    expect(levels.engineered).toContainEqual(expect.objectContaining({
      price: 90, index: 8, side: "LOW", tag: "ENGINEERED_LIQUIDITY", idmTarget: true,
    }));
  });
});
