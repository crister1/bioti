import { describe, expect, it } from "vitest";
import type { Candle } from "./types";
import { atr } from "./atr";

function legacyAtr(candles: Candle[], period = 14): number {
  if (candles.length < period + 1) return 0;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const current = candles[i];
    const previous = candles[i - 1];
    trs.push(Math.max(
      current.high - current.low,
      Math.abs(current.high - previous.close),
      Math.abs(current.low - previous.close),
    ));
  }
  const slice = trs.slice(-period);
  return slice.reduce((sum, value) => sum + value, 0) / slice.length;
}

function candlesFor(seed: number, count: number): Candle[] {
  let state = seed >>> 0;
  const random = () => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return state / 0x1_0000_0000;
  };
  let price = 100;
  return Array.from({ length: count }, (_, i) => {
    const open = price;
    const close = open + random() * 4 - 2;
    const high = Math.max(open, close) + random() * 2;
    const low = Math.min(open, close) - random() * 2;
    price = close;
    return { ts: i * 300_000, open, high, low, close, volume: 100 };
  });
}

describe("ATR trailing-window optimization parity", () => {
  it("matches the legacy full-history implementation exactly", () => {
    const periods = [0, 1, 2, 2.5, 14, 30, 100, -2.5, Number.NaN];
    for (let seed = 1; seed <= 50; seed++) {
      const candles = candlesFor(seed, 2 + seed * 3);
      for (const period of periods) {
        const expected = legacyAtr(candles, period);
        const actual = atr(candles, period);
        if (Number.isNaN(expected)) expect(actual).toBeNaN();
        else expect(actual).toBe(expected);
      }
    }
  });

  it("handles long histories while reading only the requested trailing window", () => {
    const candles = candlesFor(999, 30_000);
    expect(atr(candles, 14)).toBe(legacyAtr(candles, 14));
  });
});
