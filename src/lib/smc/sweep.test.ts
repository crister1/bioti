import { describe, expect, it } from "vitest";
import { detectLiquiditySweep } from "./sweep";
import type { Candle } from "./types";

const mk = (ts: number, high: number, low: number, close: number): Candle => ({
  ts, open: close, high, low, close, volume: 100,
});

describe("Liquidity sweep event chronology", () => {
  it("selects the latest raid event across all prior swing anchors", () => {
    const candles = [
      mk(0, 101, 98, 99),
      mk(1, 102, 97, 99),
      mk(2, 103, 95, 98), // older SSL anchor at 95
      mk(3, 102, 96, 98),
      mk(4, 101, 97, 99),
      mk(5, 102, 94, 98),
      mk(6, 103, 92, 98),
      mk(7, 104, 90, 92), // newer SSL anchor at 90
      mk(8, 103, 92, 94),
      mk(9, 102, 94, 95),
      mk(10, 101, 89, 91), // earlier raid of 90; close remains below 95
      mk(11, 102, 92, 94),
      mk(12, 105, 94, 100), // latest pre-raid swing high at 105
      mk(13, 103, 96, 100),
      mk(14, 102, 97, 100),
      mk(15, 101, 94, 96), // later raid of older 95 anchor
      mk(16, 102, 96, 99),
      mk(17, 103, 97, 100),
      mk(18, 104, 98, 100),
      mk(19, 104, 99, 101),
    ];

    const result = detectLiquiditySweep(candles, "LONG");
    expect(result.swept).toBe(true);
    expect(result.index).toBe(15);
    expect(result.level).toBe(95);
    expect(result.price).toBe(94);
    expect(result.preRaidMinor).toBe(105);
  });
});
