import { describe, expect, it } from "vitest";
import type { Candle } from "./types";
import { findBestInducementForPOI } from "./idm";

const candle = (i: number, low: number, high = low + 10): Candle => ({
  ts: i * 60_000, open: (low + high) / 2, high, low, close: (low + high) / 2, volume: 100,
});

describe("post-BOS POI-aware IDM selection", () => {
  it("selects the first confirmed swing low above a bullish POI", () => {
    const candles = [
      candle(0, 90), candle(1, 91), candle(2, 89), candle(3, 92),
      candle(4, 94), candle(5, 93), candle(6, 95), candle(7, 96),
      candle(8, 94), candle(9, 97), candle(10, 99), candle(11, 98),
      candle(12, 100), candle(13, 101), candle(14, 99), candle(15, 102),
    ];
    const result = findBestInducementForPOI(candles, { top: 90, bottom: 80 }, 3, "LONG");
    expect(result).toMatchObject({ price: 94, index: 8, isEqualLows: false });
  });

  it("does not replace the first qualifying IDM with a later, closer swing", () => {
    const candles = Array.from({ length: 14 }, (_, i) => candle(i, 100));
    candles[5] = candle(5, 95);
    candles[9] = candle(9, 91);
    const result = findBestInducementForPOI(candles, { top: 90, bottom: 80 }, 3, "LONG");
    expect(result).toMatchObject({ price: 95, index: 5, isEqualLows: false });
  });

  it("does not let a later equal-low pair replace the first qualifying IDM", () => {
    const candles = Array.from({ length: 16 }, (_, i) => candle(i, 100));
    candles[5] = candle(5, 99);
    candles[9] = candle(9, 95);
    candles[13] = candle(13, 95);
    const result = findBestInducementForPOI(candles, { top: 90, bottom: 80 }, 3, "LONG");
    expect(result).toMatchObject({ price: 99, index: 5, isEqualLows: false });
  });

  it("selects equal lows as the liquidity-concentration candidate", () => {
    const candles = [
      candle(0, 91), candle(1, 92), candle(2, 90), candle(3, 97),
      candle(4, 98), candle(5, 95), candle(6, 97), candle(7, 99),
      candle(8, 95), candle(9, 97), candle(10, 99), candle(11, 98),
      candle(12, 100), candle(13, 101), candle(14, 99), candle(15, 102),
    ];
    const result = findBestInducementForPOI(candles, { top: 90, bottom: 80 }, 3, "LONG");
    expect(result).toMatchObject({ price: 95, index: 8, isEqualLows: true });
  });

  it("mirrors the selection for a bearish POI using swing highs below the POI", () => {
    const candles = [
      candle(0, 190, 200), candle(1, 189, 199), candle(2, 191, 201), candle(3, 188, 198),
      candle(4, 186, 196), candle(5, 187, 197), candle(6, 185, 195), candle(7, 184, 194),
      candle(8, 186, 196), candle(9, 183, 193), candle(10, 181, 191), candle(11, 182, 192),
      candle(12, 180, 190), candle(13, 179, 189), candle(14, 181, 191), candle(15, 178, 188),
    ];
    const result = findBestInducementForPOI(candles, { top: 210, bottom: 200 }, 3, "SHORT");
    expect(result).toMatchObject({ price: 196, index: 8, isEqualLows: false });
  });

  it("never selects a pivot formed before BOS or on the wrong side of the POI", () => {
    const candles = [
      candle(0, 91), candle(1, 92), candle(2, 90), candle(3, 93),
      candle(4, 89), candle(5, 88), candle(6, 87), candle(7, 86),
      candle(8, 89), candle(9, 88), candle(10, 90), candle(11, 91),
    ];
    expect(findBestInducementForPOI(candles, { top: 90, bottom: 80 }, 8, "LONG")).toBeNull();
  });

  it("returns null when no confirmed post-BOS swing exists", () => {
    const candles = Array.from({ length: 8 }, (_, i) => candle(i, 100 + i));
    expect(findBestInducementForPOI(candles, { top: 90, bottom: 80 }, 4, "LONG")).toBeNull();
  });
});
