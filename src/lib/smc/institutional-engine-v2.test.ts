import { describe, expect, it } from "vitest";
import { SMCInstitutionalEngine, evaluateInstitutionalSMC, evaluateRestingLimitLifecycle } from "./institutional-engine-v2";
import type { Candle } from "./types";
import type { ConfirmedPivot, InstitutionalOrderBlock, InstitutionalSMCResult, InstitutionalSweep } from "./institutional-engine-v2";

function candle(ts: number, open: number, high: number, low: number, close: number): Candle {
  return { ts, open, high, low, close, volume: 100 };
}


function stopAnchorStructure(direction: "LONG" | "SHORT"): InstitutionalSMCResult {
  const highIndex = direction === "LONG" ? 8 : 6;
  const lowIndex = direction === "LONG" ? 6 : 2;
  const high: ConfirmedPivot = { index: highIndex, ts: highIndex, confirmedTs: highIndex + 1, price: 110, kind: "HIGH" };
  const low: ConfirmedPivot = { index: lowIndex, ts: lowIndex, confirmedTs: lowIndex + 1, price: 90, kind: "LOW" };
  const ob: InstitutionalOrderBlock = {
    direction,
    high: direction === "LONG" ? 93 : 108,
    low: direction === "LONG" ? 92 : 107,
    ts: 12,
    index: 12,
    mitigated: false,
    invalidated: false,
    displacementTs: 13,
    sweepIndex: 6,
    fvgIndex: 14,
    structureBreakIndex: 14,
  };
  const sweep: InstitutionalSweep = {
    side: direction === "LONG" ? "SSL" : "BSL",
    level: direction === "LONG" ? 90 : 110,
    wick: direction === "LONG" ? 90 : 110,
    index: 6,
    ts: 6,
  };
  return {
    trend: direction === "LONG" ? 1 : -1,
    protectedHigh: direction === "SHORT" ? high : null,
    protectedLow: direction === "LONG" ? low : null,
    externalDealingRange: { high, low },
    pivots: [high, low],
    weakHighs: [],
    weakLows: [],
    events: [],
    sweeps: [sweep],
    orderBlocks: [ob],
    inducement: null,
    plan: null,
    authorized: false,
    blockedReasons: [],
  };
}

describe("shared resting limit lifecycle", () => {
  it("keeps an untouched limit armed until a later closed candle reaches entry", () => {
    const result = evaluateRestingLimitLifecycle([
      candle(1, 105, 106, 104, 105),
      candle(2, 103, 104, 102, 103),
    ], "LONG", 100, 90, 102, 98);
    expect(result).toEqual({ status: "ARMED" });
  });

  it("fills only when a later candle touches the resting entry", () => {
    const result = evaluateRestingLimitLifecycle([
      candle(2, 103, 104, 99, 101),
    ], "LONG", 100, 90, 102, 98);
    expect(result).toMatchObject({ status: "FILLED", fillTs: 2, fillIndex: 0 });
  });

  it("cancels when the source order block invalidates before entry", () => {
    const result = evaluateRestingLimitLifecycle([
      candle(2, 99, 100, 95, 97),
    ], "LONG", 100, 90, 102, 98);
    expect(result).toMatchObject({ status: "CANCELLED" });
    expect(result.reason).toMatch(/order block invalidated/);
  });

  it("cancels an ambiguous candle that spans both entry and stop", () => {
    const result = evaluateRestingLimitLifecycle([
      candle(2, 100, 101, 89, 99),
    ], "LONG", 100, 90, 102, 98);
    expect(result).toMatchObject({ status: "CANCELLED" });
    expect(result.reason).toMatch(/Ambiguous OHLC path/);
  });
});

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
      candle(2, 101, 103, 99.5, 100),
      candle(3, 100, 101, 99.8, 100.5),
      candle(4, 101, 102, 100.2, 101.5),
      candle(5, 101.5, 101.5, 100.3, 101),
      candle(6, 100.5, 101, 98.5, 100),
      candle(7, 100, 101, 99.2, 99.5), // later opposing candle; OB must sit above protected low
      candle(8, 102, 104, 102, 103),
    ];
    const result = evaluateInstitutionalSMC(candles, candles, { pivotLookback: 1, enforceKillzones: false });
    expect(result.protectedLow?.price).toBe(98.5);
    expect(result.externalDealingRange).toEqual({
      high: expect.objectContaining({ price: 102, kind: "HIGH" }),
      low: expect.objectContaining({ price: 98.5, kind: "LOW" }),
    });
    expect(result.protectedHigh).toBeNull();
  });

  it("derives the bearish external dealing range from the confirmed protected high and intervening HTF low", () => {
    const bullishFixture = [
      candle(0, 102, 104, 101, 103),
      candle(1, 103, 104.5, 102, 104),
      candle(2, 101, 103, 99.5, 100),
      candle(3, 100, 101, 99.8, 100.5),
      candle(4, 101, 102, 100.2, 101.5),
      candle(5, 101.5, 101.5, 100.3, 101),
      candle(6, 100.5, 101, 98.5, 99.7),
      candle(7, 99, 100.5, 98.8, 99.5),
      candle(8, 100, 104, 99, 103),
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
      low: expect.objectContaining({ price: 98, kind: "LOW" }),
    });
    expect(result.protectedLow).toBeNull();
  });

  it("does not manufacture a new CHoCH dealing range from unrelated internal pivots", () => {
    const candles = [
      candle(0, 102, 104, 101, 103),
      candle(1, 103, 104.5, 102, 104),
      candle(2, 101, 103, 99.5, 100),
      candle(3, 100, 101, 99.8, 100.5),
      candle(4, 101, 102, 100.2, 101.5),
      candle(5, 101.5, 101.5, 100.3, 101),
      candle(6, 100.5, 101, 98.5, 100),
      candle(7, 100, 101, 99.2, 99.5),
      candle(8, 102, 106, 102, 105), // bullish external BOS
      candle(9, 105, 107, 99.5, 100), // makes the post-BOS high an un-swept internal pivot
      candle(10, 100, 102, 99.5, 101),
      candle(11, 101, 103, 100, 102), // unrelated internal swing high
      candle(12, 102, 102.5, 99, 100),
      candle(13, 100, 100.5, 98, 99), // unrelated internal swing low
      candle(14, 99, 99.5, 98.2, 98.4), // CHoCH below protected low; no BSL sweep anchor
    ];

    const result = evaluateInstitutionalSMC(candles, candles, {
      pivotLookback: 1,
      enforceKillzones: false,
    });

    expect(result.events.some((event) =>
      event.kind === "CHoCH" && event.direction === "SHORT"
    )).toBe(true);
    expect(result.protectedHigh).toBeNull();
    expect(result.externalDealingRange).toBeNull();
  });

  it("extends a bearish external dealing range using a newly confirmed HTF lower low", () => {
    const base = [
      candle(0, 102, 104, 101, 103),
      candle(1, 103, 104.5, 102, 104),
      candle(2, 101, 103, 99.5, 100),
      candle(3, 100, 101, 99.8, 100.5),
      candle(4, 101, 102, 100.2, 101.5),
      candle(5, 101.5, 101.5, 100.3, 101),
      candle(6, 100.5, 101, 98.5, 99.7),
      candle(7, 99, 100.5, 98.8, 99.5),
      candle(8, 100, 104, 99, 103),
    ];
    const bearish = base.map((bar) => ({
      ...bar,
      open: 200 - bar.open,
      high: 200 - bar.low,
      low: 200 - bar.high,
      close: 200 - bar.close,
    }));
    bearish.push(
      candle(9, 97, 98, 90, 91),   // decisive external bearish BOS
      candle(10, 92, 93, 88, 89),  // new external swing low
      candle(11, 89, 92, 89, 91),  // confirms the lower low
      candle(12, 91, 100, 90, 99),
    );

    const result = evaluateInstitutionalSMC(bearish, bearish, {
      pivotLookback: 1,
      enforceKillzones: false,
    });

    expect(result.trend).toBe(-1);
    expect(result.protectedHigh?.price).toBe(101.5);
    // The newly extended external LOW is not a Protected Low.
    expect(result.protectedLow).toBeNull();
    expect(result.externalDealingRange).toEqual({
      high: expect.objectContaining({ price: 101.5, kind: "HIGH" }),
      low: expect.objectContaining({
        price: 88,
        kind: "LOW",
        ts: 10,
        confirmedTs: 11,
      }),
    });
  });

  it("creates an OB when the displacement FVG forms immediately before the BOS candle", () => {
    const candles = [
      candle(0, 102, 104, 101, 103),
      candle(1, 103, 104.5, 102, 104),   // external swing high
      candle(2, 101, 103, 99.5, 100),    // prior external swing low
      candle(3, 100, 101, 99.8, 100.5),
      candle(4, 101, 102, 100.2, 101.5), // intervening swing high
      candle(5, 101.5, 101.8, 100.3, 101),
      candle(6, 101, 101.5, 98.5, 100), // SSL sweep + bearish OB origin; close reclaims prior low
      candle(7, 100, 101, 99.2, 99.5), // bearish OB origin above protected low
      candle(8, 102, 103.5, 102, 103),  // bullish FVG; confirms protected low
      candle(9, 103, 106, 102.5, 105),   // BOS closes above external swing high
    ];

    const result = evaluateInstitutionalSMC(candles, candles, {
      pivotLookback: 1,
      enforceKillzones: false,
      structureCandleDurationMs: 4,
    });

    expect(result.events.some((event) =>
      event.kind === "BOS" && event.direction === "LONG" && event.ts === 9
    )).toBe(true);
    expect(result.sweeps.some((sweep) => sweep.side === "SSL" && sweep.ts === 6)).toBe(true);
    expect(result.orderBlocks).toHaveLength(1);
    expect(result.orderBlocks[0]).toMatchObject({
      direction: "LONG",
      ts: 7,
      high: 101,
      low: 99.2,
      mitigated: false,
      displacementTs: 13,
      sweepIndex: 6,
      fvgIndex: 9,
      structureBreakIndex: 9,
    });
    expect(result.orderBlocks[0].sweepIndex).toBeLessThan(result.orderBlocks[0].index);
    expect(result.orderBlocks[0].index).toBeLessThan(result.orderBlocks[0].fvgIndex);
    expect(result.orderBlocks[0].fvgIndex).toBeLessThanOrEqual(result.orderBlocks[0].structureBreakIndex);
    // LONG POI must be strictly above the protected LOW, not equal to it.
    expect(result.protectedLow?.price).toBe(98.5);
    expect(result.orderBlocks[0].low).toBeGreaterThan(result.protectedLow!.price);
  });

  it("generates the main HTF POI before IDM or LTF execution data is available", () => {
    const structure = [
      candle(0, 102, 104, 101, 103),
      candle(1, 103, 104.5, 102, 104),
      candle(2, 101, 103, 99.5, 100),
      candle(3, 100, 101, 99.8, 100.5),
      candle(4, 101, 102, 100.2, 101.5),
      candle(5, 101.5, 101.8, 100.3, 101),
      candle(6, 101, 101.5, 98.5, 100), // external SSL sweep
      candle(7, 100, 101, 99.2, 99.5), // main HTF POI origin
      candle(8, 102, 103.5, 102, 103), // directional FVG
      candle(9, 103, 106, 102.5, 105), // confirmed external BOS
    ];

    // No execution candles are supplied: HTF POI construction must not wait
    // for IDM discovery, an IDM sweep, a POI tap, or LTF confirmation.
    const result = evaluateInstitutionalSMC(structure, [], {
      pivotLookback: 1,
      enforceKillzones: false,
      structureCandleDurationMs: 4,
    });

    expect(result.orderBlocks).toHaveLength(1);
    expect(result.orderBlocks[0]).toMatchObject({
      direction: "LONG",
      high: 101,
      low: 99.2,
      ts: 7,
      sweepIndex: 6,
      fvgIndex: 8,
      structureBreakIndex: 9,
    });
    expect(result.inducement).toBeNull();
    expect(result.poiTapTs).toBeUndefined();
    expect(result.ltfConfirmationTs).toBeUndefined();
    expect(result.plan).toBeNull();
    expect(result.blockedReasons).toContain("No execution-timeframe candles supplied.");
  });

  it("does not authorize a previously mitigated HTF order block as a fresh POI", () => {
    const candles = [
      candle(0, 102, 104, 101, 103),
      candle(1, 103, 104.5, 102, 104),
      candle(2, 101, 103, 99.5, 100),
      candle(3, 100, 101, 99.8, 100.5),
      candle(4, 101, 102, 100.2, 101.5),
      candle(5, 101.5, 101.8, 100.3, 101),
      candle(6, 101, 101.5, 98.5, 100),
      candle(7, 100, 101, 99.2, 99.5), // later opposing candle above the protected low
      candle(8, 102, 103.5, 102, 103),
      candle(9, 103, 106, 102.5, 105),
      // This later HTF candle taps the bullish OB without invalidating it.
      candle(14, 101.2, 102, 101, 101.5),
    ];

    const result = evaluateInstitutionalSMC(candles, candles, {
      pivotLookback: 1,
      enforceKillzones: false,
      structureCandleDurationMs: 4,
    });

    expect(result.orderBlocks).toHaveLength(1);
    expect(result.orderBlocks[0]).toMatchObject({ direction: "LONG", mitigated: true });
    expect(result.authorized).toBe(false);
    expect(result.blockedReasons).toContain("No valid sweep + displacement + FVG + structure Order Block.");
  });

  it("removes a bullish OB from the active array after a candle closes below its low", () => {
    const candles = [
      candle(0, 102, 104, 101, 103),
      candle(1, 103, 104.5, 102, 104),
      candle(2, 101, 103, 99.5, 100),
      candle(3, 100, 101, 99.8, 100.5),
      candle(4, 101, 102, 100.2, 101.5),
      candle(5, 101.5, 101.8, 100.3, 101),
      candle(6, 101, 101.5, 98.5, 100),
      candle(7, 100, 101, 99.2, 99.5), // opposing candle for the mirrored SHORT OB
      candle(8, 102, 103.5, 102, 103),
      candle(9, 103, 106, 102.5, 105),
      candle(10, 100, 100.5, 97, 98), // close completely below bullish OB low
    ];

    const result = evaluateInstitutionalSMC(candles, candles, {
      pivotLookback: 1,
      enforceKillzones: false,
      structureCandleDurationMs: 4,
    });

    expect(result.orderBlocks.some((ob) => ob.direction === "LONG")).toBe(false);
  });

  it("creates a bearish OB at the protected HTF high and removes it after a close above its high", () => {
    const bullishFixture = [
      candle(0, 102, 104, 101, 103),
      candle(1, 103, 104.5, 102, 104),
      candle(2, 101, 103, 99.5, 100),
      candle(3, 100, 101, 99.8, 100.5),
      candle(4, 101, 102, 100.2, 101.5),
      candle(5, 101.5, 101.8, 100.3, 101),
      candle(6, 101, 101.5, 98.5, 100),
      candle(7, 100, 101, 99.2, 99.5), // mirrors to bullish opposing candle for SHORT OB
      candle(8, 102, 103.5, 102, 103),
      candle(9, 103, 106, 102.5, 105),
    ];
    const bearishFixture = bullishFixture.map((bar) => ({
      ...bar,
      open: 200 - bar.open,
      high: 200 - bar.low,
      low: 200 - bar.high,
      close: 200 - bar.close,
    }));

    const valid = evaluateInstitutionalSMC(bearishFixture, bearishFixture, {
      pivotLookback: 1,
      enforceKillzones: false,
      structureCandleDurationMs: 4,
    });

    expect(valid.events.some((event) =>
      event.kind === "BOS" && event.direction === "SHORT" && event.ts === 9
    )).toBe(true);
    expect(valid.orderBlocks).toHaveLength(1);
    expect(valid.orderBlocks[0]).toMatchObject({
      direction: "SHORT",
      ts: 7,
      high: 100.8,
      low: 99,
      mitigated: false,
      displacementTs: 13,
      sweepIndex: 6,
      fvgIndex: 9,
      structureBreakIndex: 9,
    });
    expect(valid.orderBlocks[0].sweepIndex).toBeLessThan(valid.orderBlocks[0].index);
    expect(valid.orderBlocks[0].index).toBeLessThan(valid.orderBlocks[0].fvgIndex);
    expect(valid.orderBlocks[0].fvgIndex).toBeLessThanOrEqual(valid.orderBlocks[0].structureBreakIndex);
    // SHORT POI must be strictly below the protected HIGH, not equal to it.
    expect(valid.protectedHigh?.price).toBe(101.5);
    expect(valid.orderBlocks[0].high).toBeLessThan(valid.protectedHigh!.price);

    const invalidatedCandles = [
      ...bearishFixture,
      candle(10, 101, 103, 100.5, 102), // close completely above bearish OB high
    ];
    const invalidated = evaluateInstitutionalSMC(invalidatedCandles, invalidatedCandles, {
      pivotLookback: 1,
      enforceKillzones: false,
      structureCandleDurationMs: 4,
    });
    expect(invalidated.orderBlocks.some((ob) => ob.direction === "SHORT")).toBe(false);
  });

  it("does not count an IDM pivot formed before the HTF BOS candle closes", () => {
    const structure = [
      candle(0, 102, 104, 101, 103),
      candle(1, 103, 104.5, 102, 104),
      candle(2, 101, 103, 99.5, 100),
      candle(3, 100, 101, 99.8, 100.5),
      candle(4, 101, 102, 100.2, 101.5),
      candle(5, 101.5, 101.8, 100.3, 101),
      candle(6, 101, 101.5, 98.5, 100),
      candle(7, 99, 100.5, 98.8, 100),
      candle(8, 102, 103.5, 102, 103),
      candle(9, 103, 106, 102.5, 105),
    ];
    // The HTF BOS candle opens at 9 and closes at 13. The swing low at 10
    // forms before that close, then is swept at 14 and followed by an OB tap.
    const execution = [
      candle(8, 103, 104, 102, 103),
      candle(9, 103, 104, 102.5, 103.5),
      candle(10, 103, 103.5, 101.6, 102),
      candle(11, 102, 103, 102, 102.5),
      candle(12, 102.5, 104, 102.2, 103.5),
      candle(13, 103.5, 104, 102.5, 103),
      candle(14, 103, 103.5, 101.55, 102),
      candle(15, 102, 102.2, 101.4, 101.6),
      candle(16, 101.4, 103, 101.6, 102.8),
    ];

    const result = evaluateInstitutionalSMC(structure, execution, {
      pivotLookback: 1,
      enforceKillzones: false,
      candleDurationMs: 1,
      structureCandleDurationMs: 4,
    });

    expect(result.orderBlocks[0]?.displacementTs).toBe(13);
    expect(result.inducement).toBeNull();
    expect(result.poiTapTs).toBeUndefined();
  });

  it("allows a fresh IDM-sweep→POI-tap sequence after an earlier pre-IDM POI touch", () => {
    const structure = [
      candle(0, 102, 104, 101, 103),
      candle(1, 103, 104.5, 102, 104),
      candle(2, 101, 103, 99.5, 100),
      candle(3, 100, 101, 99.8, 100.5),
      candle(4, 101, 102, 100.2, 101.5),
      candle(5, 101.5, 101.8, 100.3, 101),
      candle(6, 101, 101.5, 98.5, 100),
      // Keep the bullish POI in discount so a valid LONG IDM can form
      // between the OB and equilibrium.
      candle(7, 99.7, 99.8, 99.2, 99.3),
      candle(8, 102, 103.5, 102, 103),
      candle(9, 103, 106, 102.5, 105),
    ];
    const execution = [
      candle(13, 100.2, 100.4, 99.7, 100), // first execution candle at the confirmed HTF close
      candle(14, 100.1, 100.4, 100.1, 100.2),
      candle(15, 100.2, 100.5, 100, 100.3), // IDM pivot: discount and above POI
      candle(16, 100.3, 100.6, 100.1, 100.4), // confirms IDM
      candle(17, 100.4, 100.5, 100.2, 100.3), // IDM is now knowable
      candle(18, 100.3, 100.4, 99.9, 100), // sweep after confirmation
      candle(19, 100, 100.3, 99.7, 100.1), // subsequent POI retap
    ];

    const result = evaluateInstitutionalSMC(structure, execution, {
      pivotLookback: 1,
      enforceKillzones: false,
      candleDurationMs: 1,
      structureCandleDurationMs: 4,
    });

    expect(result.orderBlocks[0]).toMatchObject({ direction: "LONG", high: 99.8, low: 99.2 });
    expect(result.inducement).toMatchObject({ level: 100, pivotTs: 15, sweptTs: 18 });
    expect(result.poiTapTs).toBe(19);
  });

  it("does not skip the first qualifying IDM when a later IDM has a valid sweep and OB tap", () => {
    const execution = [
      candle(14, 99, 100, 97, 98),       // before first IDM
      candle(15, 98, 99, 96, 97),        // first qualifying discount IDM
      candle(16, 97, 99, 97, 98),        // confirms first IDM
      candle(17, 98, 100, 99, 99.5),
      candle(18, 99, 100, 98, 99),       // later qualifying IDM
      candle(19, 99, 100, 99, 99.5),     // confirms later IDM
      candle(20, 99.5, 100, 97.5, 98),   // sweeps the later IDM, but not the first
      // This OB tap also trades below 96, so it sweeps the FIRST IDM too.
      // The engine must keep 96 as authoritative rather than promote 98.
      candle(21, 94, 94.5, 92.5, 93),
    ];
    const result = evaluateInstitutionalSMC([], execution, {
      pivotLookback: 1,
      enforceKillzones: false,
      candleDurationMs: 1,
    }, stopAnchorStructure("LONG"));

    // The POI tap at 21 also sweeps the first IDM at 96. It is therefore
    // the first IDM that must be retained; the later IDM at 98 is never promoted.
    // Authorization still fails because there is no post-tap LTF confirmation.
    expect(result.inducement).toMatchObject({ level: 96, pivotTs: 15, sweptTs: 21 });
    expect(result.poiTapTs).toBe(21);
    expect(result.authorized).toBe(false);
    expect(result.blockedReasons).toContain(
      "No post-tap LTF execution Order Block and confirmed CHoCH / engulfing shift.",
    );
  });

  it("anchors LONG stops beyond the external SSL sweep wick, not the OB edge", () => {
    const execution = [
      candle(14, 94.8, 95, 94.5, 94.7),
      candle(15, 94.6, 95, 94, 94.5),
      candle(16, 94.5, 95, 94.5, 94.8),
      candle(17, 94.8, 95, 93.8, 94),
      candle(18, 94.1, 94.5, 92.8, 94.2),
      candle(19, 94.5, 94.6, 94, 94.1),
      candle(20, 94, 94.7, 93.9, 94.6),
    ];
    const result = evaluateInstitutionalSMC([], execution, {
      pivotLookback: 1, enforceKillzones: false, slBufferPercent: 0.0003,
    }, stopAnchorStructure("LONG"));

    expect(result.authorized).toBe(true);
    expect(result.plan?.sweptLiquidity).toMatchObject({ side: "SSL", wick: 90, index: 6 });
    expect(result.plan!.stopLoss).toBeLessThan(90);
    expect(result.plan!.stopLoss).toBeLessThan(result.plan!.ob.low);
    expect(result.plan!.executionOb.ts).toBeGreaterThan(result.poiTapTs!);
    expect(result.plan!.entry).toBe((result.plan!.executionOb.high + result.plan!.executionOb.low) / 2);
    expect(result.plan!.ob).toMatchObject({ direction: "LONG", high: 93, low: 92 });
    expect(result.plan!.executionOb).not.toMatchObject({ high: result.plan!.ob.high, low: result.plan!.ob.low });
    expect(result.plan!.riskReward).toBeGreaterThanOrEqual(3);
  });

  it("anchors SHORT stops beyond the external BSL sweep wick, not the OB edge", () => {
    const execution = [
      candle(14, 105, 105.5, 104.5, 105.1),
      candle(15, 105.2, 106, 104.5, 105.5),
      candle(16, 105.4, 105.5, 104.6, 105),
      candle(17, 105.7, 106.2, 105.4, 105.9),
      candle(18, 105.8, 107.2, 105.5, 106.8),
      candle(19, 105.5, 106, 105.3, 105.8),
      candle(20, 106, 106.1, 105.2, 105.3),
    ];
    const result = evaluateInstitutionalSMC([], execution, {
      pivotLookback: 1, enforceKillzones: false, slBufferPercent: 0.0003,
    }, stopAnchorStructure("SHORT"));

    expect(result.authorized).toBe(true);
    expect(result.plan?.sweptLiquidity).toMatchObject({ side: "BSL", wick: 110, index: 6 });
    expect(result.plan!.stopLoss).toBeGreaterThan(110);
    expect(result.plan!.stopLoss).toBeGreaterThan(result.plan!.ob.high);
    expect(result.plan!.executionOb.ts).toBeGreaterThan(result.poiTapTs!);
    expect(result.plan!.entry).toBe((result.plan!.executionOb.high + result.plan!.executionOb.low) / 2);
    expect(result.plan!.ob).toMatchObject({ direction: "SHORT", high: 108, low: 107 });
    expect(result.plan!.executionOb).not.toMatchObject({ high: result.plan!.ob.high, low: result.plan!.ob.low });
    expect(result.plan!.riskReward).toBeGreaterThanOrEqual(3);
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
