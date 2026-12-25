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
      candle(5, 9.5, 11.5, 8, 11.1),
    ];
    const result = evaluateInstitutionalSMC(candles, candles, { pivotLookback: 1, enforceKillzones: false });
    expect(result.events.some((event) => event.kind === "BOS" && event.ts === 4)).toBe(false);
    expect(result.events.some((event) => event.kind === "BOS" && event.ts === 5)).toBe(true);
  });


  it("uses the outermost confirmed HTF swing for external BOS, not an internal pivot", () => {
    const candles = [
      candle(1, 6, 7, 5, 6),
      candle(2, 8, 10, 6, 8),
      candle(3, 6, 8, 5, 6),
      candle(4, 7, 9, 6, 8),
      candle(5, 7, 8.5, 6.5, 8),
      // Closes above the smaller internal swing high (9), but below the
      // external HTF swing high (10): this must not be an external BOS.
      candle(6, 8, 9.6, 7, 9.5),
      candle(7, 9.5, 10.2, 8, 10.1),
    ];
    const result = evaluateInstitutionalSMC(candles, candles, {
      pivotLookback: 1,
      enforceKillzones: false,
    });

    expect(result.events.some((event) => event.kind === "BOS" && event.ts === 6)).toBe(false);
    expect(result.events.some((event) => event.kind === "BOS" && event.direction === "LONG" && event.ts === 7)).toBe(true);
    // An external BOS must not manufacture a protected level from an arbitrary
    // candle low. A confirmed external SSL sweep + intervening swing close is required.
    expect(result.protectedLow).toBeNull();
  });

  it("derives the bullish external dealing range from the confirmed intervening HTF high and protected low", () => {
    const candles = [
      candle(0, 102, 104, 101, 103),
      candle(1, 103, 104.5, 102, 104),
      candle(2, 104, 105, 99.5, 100.5),
      candle(3, 100.5, 100.7, 99.8, 100.2),
      candle(4, 100.2, 101, 99.7, 100),
      candle(5, 100, 100.3, 99.6, 100.1),
      candle(6, 100.1, 100.4, 98.5, 99),
      candle(7, 99, 99.5, 98.8, 99.2),
      candle(8, 99.2, 106, 99, 105.5),
      candle(9, 105.5, 107, 104, 106.5),
    ];
    const result = evaluateInstitutionalSMC(candles, candles, { pivotLookback: 1, enforceKillzones: false });
    expect(result.protectedLow?.price).toBe(98.5);
    expect(result.externalDealingRange).toEqual({
      high: expect.objectContaining({ price: 105, kind: "HIGH" }),
      low: expect.objectContaining({ price: 98.5, kind: "LOW" }),
    });
    expect(result.protectedHigh).toBeNull();
  });

  it("derives the bearish external dealing range from the confirmed protected high and intervening HTF low", () => {
    const bullishFixture = [
      candle(0, 102, 104, 101, 103),
      candle(1, 103, 104.5, 102, 104),
      candle(2, 104, 105, 99.5, 100.5),
      candle(3, 100.5, 100.7, 99.8, 100.2),
      candle(4, 100.2, 101, 99.7, 100),
      candle(5, 100, 100.3, 99.6, 100.1),
      candle(6, 100.1, 100.4, 98.5, 99),
      candle(7, 99, 99.5, 98.8, 99.2),
      candle(8, 99.2, 106, 99, 105.5),
      candle(9, 105.5, 107, 104, 106.5),
    ];
    const candles = bullishFixture.map((bar) => ({
      ...bar,
      open: 200 - bar.open,
      high: 200 - bar.low,
      low: 200 - bar.high,
      close: 200 - bar.close,
    }));
    const result = evaluateInstitutionalSMC(candles, candles, { pivotLookback: 1, enforceKillzones: false });
    expect(result.protectedHigh?.price).toBe(101.5);
    expect(result.externalDealingRange).toEqual({
      high: expect.objectContaining({ price: 101.5, kind: "HIGH" }),
      low: expect.objectContaining({ price: 95, kind: "LOW" }),
    });
    expect(result.protectedLow).toBeNull();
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
