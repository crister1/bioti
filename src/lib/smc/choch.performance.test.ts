import { describe, expect, it } from "vitest";
import type { Candle, Direction } from "./types";
import { findSwings } from "./liquidity";
import { bodyBreaks, findLatestBreak } from "./choch";

function naiveLatestBreak(
  candles: Candle[],
  pivots: number[],
  direction: Direction,
  minBarsAfterPivot: number,
): { swing: number; at: number } | null {
  let latest: { swing: number; at: number } | null = null;
  for (const swing of pivots) {
    const level = direction === "LONG" ? candles[swing].high : candles[swing].low;
    for (let i = swing + minBarsAfterPivot; i < candles.length; i++) {
      const c = candles[i];
      const breaks = direction === "LONG"
        ? c.close > c.open && c.close > level
        : c.close < c.open && c.close < level;
      if (breaks) {
        if (!latest || i > latest.at) latest = { swing, at: i };
        break;
      }
    }
  }
  return latest;
}

function seededCandles(seed: number, count: number): Candle[] {
  let state = seed >>> 0;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
  let price = 100;
  return Array.from({ length: count }, (_, i) => {
    const open = price;
    const close = open + (random() - 0.5) * 8;
    const high = Math.max(open, close) + random() * 3;
    const low = Math.min(open, close) - random() * 3;
    price = close;
    return { ts: 1_700_000_000_000 + i * 300_000, open, high, low, close, volume: 100 + random() * 50 };
  });
}

describe("Heap-based BOS scan parity", () => {
  it("matches the original nested scan for both directions and BOS confirmation delays", () => {
    for (let seed = 1; seed <= 100; seed++) {
      const candles = seededCandles(seed, 30 + (seed % 90));
      const { highs, lows } = findSwings(candles);
      for (const direction of ["LONG", "SHORT"] as const) {
        const pivots = direction === "LONG" ? highs : lows;
        for (const gap of [1, 2]) {
          expect(findLatestBreak(candles, pivots, direction, gap)).toEqual(
            naiveLatestBreak(candles, pivots, direction, gap),
          );
        }
      }
    }
  });
});

describe("Strict CHoCH body-break predicate", () => {
  const candle = (open: number, high: number, low: number, close: number): Candle => ({
    ts: 1_700_000_000_000,
    open,
    high,
    low,
    close,
    volume: 100,
  });

  it("requires a directional body and a close beyond the level", () => {
    expect(bodyBreaks(candle(100, 101, 97, 98), 99, "SHORT")).toBe(true);
    expect(bodyBreaks(candle(100, 102, 99, 101), 101, "LONG")).toBe(false);
    expect(bodyBreaks(candle(100, 102, 98, 101), 100, "LONG")).toBe(true);
    expect(bodyBreaks(candle(100, 101, 97, 99), 99, "SHORT")).toBe(false);
    // A wick through the level with a close back inside is not a body break.
    expect(bodyBreaks(candle(100, 102, 97, 100.5), 99, "SHORT")).toBe(false);
    expect(bodyBreaks(candle(100, 103, 99, 100.5), 102, "LONG")).toBe(false);
  });
});
