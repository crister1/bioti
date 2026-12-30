import { describe, expect, it } from "vitest";
import type { Candle } from "./types";
import { detectCHoCH } from "./choch";

const mk = (ts: number, open: number, high: number, low: number, close: number): Candle => ({
  ts, open, high, low, close, volume: 100,
});

// Bearish continuation LL body close → confirmed LH → bullish body close above LH.
const bullishSequence = (): Candle[] => [
  mk(0, 97, 100, 95, 98),
  mk(1, 98, 105, 93, 101),
  mk(2, 100, 103, 90, 92), // prior swing low
  mk(3, 96, 107, 94, 100),
  mk(4, 100, 110, 96, 108), // prior swing high
  mk(5, 101, 106, 95, 102),
  mk(6, 100, 104, 92, 99),
  mk(7, 91, 100, 85, 88), // LL: bearish body close below prior swing-low close
  mk(8, 89, 101, 90, 99),
  mk(9, 99, 103, 92, 100),
  mk(10, 100, 104, 94, 102),
  mk(11, 104, 105, 95, 103), // confirmed LH, lower wick high and lower body close
  mk(12, 102, 103, 96, 101),
  mk(13, 101, 104, 97, 102),
  mk(14, 88, 90, 82, 84), // bearish body close below the LL swing low
  mk(15, 100, 108, 98, 106), // bullish body close above the LH body level
  mk(16, 106, 110.5, 104, 109),
  mk(17, 109, 109.5, 105, 108),
  mk(18, 108, 108.5, 106, 107),
  mk(19, 107, 109, 107, 108),
];

const mirror = (candles: Candle[]): Candle[] => candles.map((c) => ({
  ts: c.ts,
  open: 200 - c.open,
  high: 200 - c.low,
  low: 200 - c.high,
  close: 200 - c.close,
  volume: c.volume,
}));

describe("Strict CHoCH — three-phase body-close structure", () => {
  it("confirms bullish only after LL body close, confirmed LH, then body close above LH", () => {
    const result = detectCHoCH(bullishSequence(), "LONG", "strict");
    expect(result.valid).toBe(true);
    expect(result.validationType).toBe("BODY_CHOCH_STRICT");
    expect(result.index).toBe(15);
    expect(result.preRaidLevel).toBe(103);
  });

  it("confirms the exact mirrored bearish sequence", () => {
    const result = detectCHoCH(mirror(bullishSequence()), "SHORT", "strict");
    expect(result.valid).toBe(true);
    expect(result.validationType).toBe("BODY_CHOCH_STRICT");
    expect(result.index).toBe(15);
    expect(result.preRaidLevel).toBe(97);
  });

  it("rejects a wick through the LH when the candle body does not close above it", () => {
    const candles = bullishSequence();
    candles[15] = mk(15, 100, 108, 98, 102);
    candles.splice(16);
    const result = detectCHoCH(candles, "LONG", "strict");
    expect(result.valid).toBe(false);
  });

  it("does not count a break during the two candles needed to confirm the LH pivot", () => {
    const candles = bullishSequence();
    candles[12] = mk(12, 102, 104.5, 96, 104);
    candles[13] = mk(13, 102, 104.8, 97, 104.5);
    candles[14] = mk(14, 104.5, 104.9, 101, 102);
    candles[15] = mk(15, 109, 110.5, 104, 108);
    candles[16] = mk(16, 108, 109.5, 105, 107);
    candles[17] = mk(17, 107, 108.5, 106, 106.5);
    candles[18] = mk(18, 108, 109, 107, 107.5);
    candles[19] = mk(19, 109, 110, 108, 108.5);
    const result = detectCHoCH(candles, "LONG", "strict");
    expect(result.valid).toBe(false);
  });
});
