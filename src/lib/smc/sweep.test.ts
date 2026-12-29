import { describe, expect, it } from "vitest";
import { detectLiquiditySweep } from "./sweep";
import type { Candle } from "./types";

const mk = (ts: number, high: number, low: number, close: number): Candle => ({
  ts, open: close, high, low, close, volume: 100,
});

describe("November liquidity sweep selection", () => {
  it("prioritizes the newest confirmed swing anchor and returns its first qualifying raid", () => {
    const candles = [
      mk(0, 101, 98, 99),
      mk(1, 102, 97, 99),
      mk(2, 103, 95, 98),
      mk(3, 102, 96, 98),
      mk(4, 101, 97, 99),
      mk(5, 102, 94, 98),
      mk(6, 103, 92, 98),
      mk(7, 104, 90, 92),
      mk(8, 103, 92, 94),
      mk(9, 102, 94, 95),
      mk(10, 101, 89, 91),
      mk(11, 102, 92, 94),
      mk(12, 105, 94, 100),
      mk(13, 103, 96, 100),
      mk(14, 102, 97, 100),
      mk(15, 101, 94, 96),
      mk(16, 102, 96, 99),
      mk(17, 103, 97, 100),
      mk(18, 104, 98, 100),
      mk(19, 104, 99, 101),
    ];

    const result = detectLiquiditySweep(candles, "LONG");
    expect(result.swept).toBe(true);
    // The November detector scans swing anchors newest-first, then finds
    // the first qualifying raid after that anchor.
    expect(result.index).toBe(10);
    expect(result.level).toBe(90);
    expect(result.price).toBe(89);
  });
});
