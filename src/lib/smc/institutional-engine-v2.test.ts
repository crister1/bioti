import { describe, expect, it } from "vitest";
import { SMCInstitutionalEngine, evaluateInstitutionalSMC } from "./institutional-engine-v2";
import type { Candle } from "./types";

function candle(ts: number, open: number, high: number, low: number, close: number): Candle {
  return { ts, open, high, low, close, volume: 100 };
}

describe("institutional SMC engine v2", () => {
  it("does not authorize a trade without confirmed structure, OB, inducement and execution", () => {
    const candles = [
      candle(1, 5, 6, 4, 5),
      candle(2, 5, 7, 4.5, 6),
      candle(3, 6, 6.5, 4.8, 5.5),
      candle(4, 5.5, 6, 4.9, 5.2),
    ];
    const result = evaluateInstitutionalSMC(candles, candles, { pivotLookback: 1, enforceKillzones: false });
    expect(result.authorized).toBe(false);
    expect(result.plan).toBeNull();
    expect(result.blockedReasons.length).toBeGreaterThan(0);
  });

  it("requires a body close beyond a confirmed swing for BOS", () => {
    const candles = [
      candle(1, 5, 7, 4, 6),
      candle(2, 6, 10, 5, 8),
      candle(3, 7, 8, 5, 6),
      // This candle wicks above the swing high but closes below it.
      candle(4, 6, 11, 5.5, 9.5),
      candle(5, 9.5, 10.5, 8, 10.1),
    ];
    const result = evaluateInstitutionalSMC(candles, candles, { pivotLookback: 1, enforceKillzones: false });
    expect(result.events.some((event) => event.kind === "BOS" && event.ts === 4)).toBe(false);
    expect(result.events.some((event) => event.kind === "BOS" && event.ts === 5)).toBe(true);
  });

  it("rejects duplicate or out-of-order websocket candles", () => {
    const engine = new SMCInstitutionalEngine({ pivotLookback: 1 });
    engine.onCandleClose(candle(10, 5, 6, 4, 5));
    expect(() => engine.onCandleClose(candle(10, 5, 6, 4, 5))).toThrow(/strictly increasing/);
    expect(() => engine.onCandleClose(candle(9, 5, 6, 4, 5))).toThrow(/strictly increasing/);
  });

  it("does not authorize entries outside institutional UTC killzones", () => {
    const result = evaluateInstitutionalSMC([], [], { enforceKillzones: true });
    expect(result.authorized).toBe(false);
  });
});
