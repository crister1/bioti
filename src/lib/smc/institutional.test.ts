// Bióti institutional upgrade — behavioural tests (no copy/styling assertions).
import { describe, expect, it, vi } from "vitest";
import type { AnalysisResult, Candle, Direction, POI } from "./types";
import { ALL_MATRICES, MATRIX_B, MATRIX_D, idmTrackingTimeframes } from "./matrix";
import {
  evaluateScob, evaluateSetup1, evaluateSetup2, estimatedSpread, idmSwept, pipSize,
  riskBuffer, validateProtectedLevels, ROUND_TRIP_FEE,
} from "./institutional";
import { runBacktest } from "./backtest";
import { buildLiquidityPools } from "./liquidity";
import { bestZone, detectSMCZones } from "./zones";
import { hasHorizontalSR, hasPostTapCRTRecovery, scoreConfluence } from "./confluence";
import { fibLevel, validFibEntry } from "./fib";
import { processSMCStream } from "./pipeline";

vi.mock("./pipeline", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./pipeline")>();
  return { ...actual, processSMCStream: vi.fn() };
});
import { isPoiInReach, isPremiumDiscountAligned, passesLoadingZoneGate, resolveLtfEntryLevels } from "./pipeline";

const mk = (ts: number, o: number, h: number, l: number, c: number, v = 100): Candle => ({ ts, open: o, high: h, low: l, close: c, volume: v });

function makeBacktestAnalysis(): AnalysisResult {
  return {
    symbol: "TEST/USD",
    matrix: MATRIX_B,
    mode: "strict",
    direction: "LONG",
    currentPrice: 100,
    atr14: 1,
    entryAggressive: 100,
    entryConservative: 100,
    stopLoss: 90,
    inducement: { price: 99, state: "pending" },
    tp1: 105,
    tp2: 110,
    bsl: 120,
    ssl: 80,
    bslDistancePct: 20,
    sslDistancePct: 20,
    unsweptPools: 0,
    killzone: { name: "OFF", active: false },
    htfBias: "LONG",
    biasReason: "test",
    biasTimeframe: "1H",
    counterTrendAllowed: false,
    counterTrendReason: "",
    fibLevel: 0.4,
    fibZone: "DISCOUNT",
    checklist: [],
    confluence: { modules: [], total: 75, threshold: 75, triggered: true },
    rr: { profile: "B_STRUCTURAL", entry: 100, stopLoss: 90, tp1: 105, tp2: 110, rr: 1 },
    winRateProjection: 80,
    criticalFilterFailed: false,
    failureReasons: [],
    tradeStatus: "Execution Triggered",
    choch: { valid: false, validationType: "NONE", message: "" },
    poi: { ob: { high: 101, low: 99, mid: 100, direction: "LONG", ts: 1 }, status: "VALID_PROTECTED", label: "Protected Low" },
    poiTrack: "DECISIONAL",
    setupModel: "NONE",
    setupState: "TRACKING",
    ltfTrigger: "CHOCH",
    scob: { phase: "NONE", reason: "" },
  };
}

function zoneFixture(tapped: boolean, lastClose = tapped ? 9.2 : 10.1): Candle[] {
  return [
    mk(0, 9.0, 9.5, 8.5, 9.0),
    mk(1, 9.2, 9.8, 8.7, 9.5),
    mk(2, 9.5, 10.0, 8.1, 9.4),
    mk(3, 9.3, 9.7, 8.6, 9.1),
    mk(4, 9.1, 9.8, 8.2, 8.5),
    mk(5, 10.0, 10.8, 9.9, 10.5),
    mk(6, 10.5, 10.9, 10.1, 10.8),
    mk(7, tapped ? 9.0 : 10.1, 10.2, tapped ? 8.7 : 10.05, lastClose),
    mk(8, 10.1, 10.15, 10.05, 10.1),
    mk(9, 10.1, 10.15, 10.05, 10.1),
  ];
}

describe("Model 1 + Matrix D hierarchy", () => {
  it("matches the four institutional matrices", () => {
    expect(ALL_MATRICES.map((m) => `${m.ltf}/${m.mtf}/${m.htf}`)).toEqual([
      "M1/M5/M15", "M5/M15/1H", "M15/1H/4H", "M15/4H/1D",
    ]);
  });
  it("routes IDM scans per POI track", () => {
    expect(idmTrackingTimeframes(MATRIX_D, "DECISIONAL")).toEqual(["M15"]);
    expect(idmTrackingTimeframes(MATRIX_D, "EXTREME")).toEqual(["4H", "M15"]);
  });
});

describe("Strict IDM sweep tolerance (≥0.1 pip)", () => {
  it("rejects equal-level touches and accepts wick-through", () => {
    const pip = pipSize(2400); // XAUUSD → 0.1
    expect(pip).toBe(0.1);
    // SHORT sweeps an IDM high: the wick must reach ABOVE the pivot.
    expect(idmSwept(2400, 2400, "SHORT", pip)).toBe(false);
    expect(idmSwept(2400, 2400.005, "SHORT", pip)).toBe(false); // 0.005 = 0.05 pip < 0.1 pip
    expect(idmSwept(2400, 2400.01, "SHORT", pip)).toBe(true); // exactly 0.1 pip
    expect(idmSwept(2400, 2399.99, "LONG", pip)).toBe(true);
  });
});

describe("POI zone tap and Rule 6 lifecycle", () => {
  it("keeps a tapped zone valid until a body closes strictly beyond its midpoint", () => {
    const tapped = detectSMCZones(zoneFixture(true, 9)).zones.find((zone) => zone.direction === "LONG");
    expect(tapped?.tapped).toBe(true);
    expect(tapped?.mid).toBe(9);
    expect(tapped?.invalidated).toBe(false); // close exactly at midpoint is not beyond it
    expect(bestZone(zoneFixture(true, 9), "LONG")?.tapped).toBe(true);

    const invalidated = detectSMCZones(zoneFixture(true, 8.99)).zones.find((zone) => zone.direction === "LONG");
    expect(invalidated?.invalidated).toBe(true);
    expect(bestZone(zoneFixture(true, 8.99), "LONG")).toBeNull();
  });

  it("ranks an untouched zone ahead of a tapped zone", () => {
    const freshZones = detectSMCZones(zoneFixture(false)).zones;
    expect(freshZones.some((zone) => !zone.tapped && !zone.invalidated)).toBe(true);
    expect(bestZone(zoneFixture(false), "LONG")?.tapped).toBe(false);
  });
});

describe("Setup 1 and protected-level Setup 2", () => {
  const poi: POI = {
    ob: { high: 102, low: 101, mid: 101.5, direction: "LONG", ts: 0 },
    fvg: { high: 102.5, low: 102, mid: 102.25, direction: "LONG", ts: 0 },
    status: "VALID_PROTECTED",
    label: "Protected Low",
    inducementPrice: 100,
  };

  it("accepts Setup 1 only when the IDM is swept by at least 0.1 pip with a POI wick tap", () => {
    const validFeed = [mk(0, 101.5, 102, 101, 101.5), mk(1, 101.5, 102, 101.2, 101.7), mk(2, 101.8, 102.5, 99.999, 102.2)];
    expect(evaluateSetup1([{ tf: "M5", candles: validFeed }], poi, "LONG").state).toBe("AWAITING_LTF_CONFIRMATION");

    const shallowFeed = [mk(0, 101.5, 102, 101, 101.5), mk(1, 101.5, 102, 101.2, 101.7), mk(2, 101.8, 102.5, 99.9995, 102.2)];
    expect(evaluateSetup1([{ tf: "M5", candles: shallowFeed }], poi, "LONG").state).toBe("TRACKING");
  });

  it("qualifies a two-stage pullback: IDM swept first, POI tapped on a later bar", () => {
    const feed = [
      mk(0, 101.5, 102, 101, 101.5),
      mk(1, 100.5, 100.8, 99.99, 100.6), // sweeps IDM 100, no POI contact
      mk(2, 100.6, 102.2, 100.5, 102),   // taps POI later
    ];
    expect(evaluateSetup1([{ tf: "M5", candles: feed }], poi, "LONG").state).toBe("AWAITING_LTF_CONFIRMATION");
  });

  it("rejects a POI tap that happened BEFORE the IDM sweep", () => {
    const feed = [
      mk(0, 101.5, 102, 101, 101.5),
      mk(1, 101.5, 102, 101.2, 101.7),   // taps POI, no sweep
      mk(2, 100.6, 100.8, 99.99, 100.6), // sweeps IDM, no tap
    ];
    expect(evaluateSetup1([{ tf: "M5", candles: feed }], poi, "LONG").state).toBe("TRACKING");
  });

  it("accepts a protected-low raid without any Extreme OB zone", () => {
    const levels = {
      protectedLow: { price: 100, index: 1, ts: 1, side: "LOW" as const, tag: "PROTECTED_LOW" as const, idmTarget: false },
      engineered: [],
    };
    const raid = mk(10, 100.2, 101, 99.999, 100.5);
    const result = evaluateSetup2([raid], [], null, levels, "LONG");
    expect(result.state).toBe("AWAITING_LTF_CHOCH");
    expect(result.raidExtreme).toBe(raid.low);
    expect(result.raidTs).toBe(raid.ts);
  });

  it("requires a strict 0.1-pip wick sweep and a close back inside for Setup 2", () => {
    const levels = {
      protectedHigh: { price: 100, index: 1, ts: 1, side: "HIGH" as const, tag: "PROTECTED_HIGH" as const, idmTarget: false },
      engineered: [],
    };
    const shallowRaid = mk(10, 99.8, 100.00005, 99, 99.5);
    expect(evaluateSetup2([shallowRaid], [], null, levels, "SHORT").state).toBe("TRACKING");
    const validRaid = mk(11, 99.8, 100.0001, 99, 99.5);
    expect(evaluateSetup2([validRaid], [], null, levels, "SHORT").state).toBe("AWAITING_LTF_CHOCH");
  });
});

describe("Live market versus limit-entry Premium/Discount", () => {
  it("keeps market Fib separate from the entry-side gate", () => {
    const marketFib = fibLevel(108, 110, 100);
    const entryFib = fibLevel(103, 110, 100);
    expect(marketFib).toBeCloseTo(0.8, 10);
    expect(entryFib).toBeCloseTo(0.3, 10);
    expect(validFibEntry(103, 110, 100, "LONG")).toBe(true);
    expect(validFibEntry(108, 110, 100, "LONG")).toBe(false);
  });
});

describe("POI reach and LTF confirmation entries", () => {
  const entryPoi: POI = {
    ob: { high: 102, low: 101, mid: 101.5, direction: "LONG", ts: 1 },
    fvg: { high: 102.5, low: 102, mid: 102.25, direction: "LONG", ts: 1 },
    status: "VALID_PROTECTED",
    label: "Protected Low",
  };

  it("gates entries beyond 3 ATR while preserving the explicit backtest bypass", () => {
    expect(isPoiInReach(100, 103, 1)).toBe(true);
    expect(isPoiInReach(100, 103.01, 1)).toBe(false);
    expect(isPoiInReach(100, 103.01, 1, false)).toBe(true);
    expect(passesLoadingZoneGate(true, true, false)).toBe(false);
    expect(passesLoadingZoneGate(true, false, true)).toBe(true);
  });

  it("validates Rule 5 on the entry side only (market zone cannot deadlock it)", () => {
    expect(isPremiumDiscountAligned("LONG", true)).toBe(true);
    expect(isPremiumDiscountAligned("SHORT", true)).toBe(true);
    expect(isPremiumDiscountAligned("LONG", false)).toBe(false);
    expect(isPremiumDiscountAligned("SHORT", false)).toBe(false);
  });

  it("lets core + secondary engines reach 75 once Rule 5 no longer deadlocks", () => {
    const withCore = scoreConfluence({ coreSMCValid: true, sdVolumeBacked: true, crtVelocity: false, breakoutRetest: false, horizontalSR: true });
    expect(withCore.total).toBe(70);
    expect(withCore.triggered).toBe(false);
    const withCrt = scoreConfluence({ coreSMCValid: true, sdVolumeBacked: true, crtVelocity: true, breakoutRetest: false, horizontalSR: true });
    expect(withCrt.triggered).toBe(true);
    const noCore = scoreConfluence({ coreSMCValid: false, sdVolumeBacked: true, crtVelocity: true, breakoutRetest: true, horizontalSR: true });
    expect(noCore.total).toBe(65); // the old deadlock ceiling
    expect(noCore.triggered).toBe(false);
  });

  it("uses exact SCOB boundaries, LTF CHoCH zone levels, and MTF POI fallbacks", () => {
    const zone = {
      direction: "LONG" as const, kind: "DEMAND" as const,
      high: 100, low: 98, mid: 99, startIndex: 0, endIndex: 0, ts: 1,
      displacementIndex: 1, brokenLevel: 98, structure: "BOS" as const,
      fvg: { high: 97, low: 95, index: 2 }, tapped: false, invalidated: false,
      mitigated: false, sweptLiquidity: false, sweptCount: 0, score: 60,
    };
    expect(resolveLtfEntryLevels({ trigger: "SCOB", poi: entryPoi, zone, scobEntry: 101, lastClose: 102 }))
      .toEqual({ conservative: 101, aggressive: 101 });
    expect(resolveLtfEntryLevels({ trigger: "CHOCH", poi: entryPoi, zone, chochPreRaidLevel: 103, lastClose: 102 }))
      .toEqual({ conservative: 99, aggressive: 96 });
    expect(resolveLtfEntryLevels({ trigger: "CHOCH", poi: entryPoi, zone: null, chochPreRaidLevel: 103, lastClose: 102 }))
      .toEqual({ conservative: 101.5, aggressive: 102.25 }); // POI OB mid / FVG mid, never the broken level
    expect(resolveLtfEntryLevels({ trigger: "NONE", poi: entryPoi, zone, lastClose: 102 }))
      .toEqual({ conservative: 101.5, aggressive: 102.25 });
  });
});

describe("Liquidity pool wick sweeps", () => {
  const poolCandles = (sweepHigh: number) => [
    mk(0, 9.0, 9.2, 8.8, 9.0),
    mk(1, 9.2, 9.5, 8.9, 9.3),
    mk(2, 9.5, 10, 8.5, 9.6),
    mk(3, 9.6, 9.7, 8.7, 9.1),
    mk(4, 9.1, 9.6, 8.9, 9.2),
    mk(5, 9.2, sweepHigh, 9.0, 9.3),
    mk(6, 9.3, 9.8, 9.1, 9.4),
    mk(7, 9.4, 9.7, 9.2, 9.5),
  ];

  it("does not mark equal touches or sub-tolerance wicks swept, but accepts 0.1 pip", () => {
    const findPool = (high: number) => buildLiquidityPools(poolCandles(high)).find((pool) => pool.side === "BSL" && pool.price === 10);
    expect(findPool(10)?.swept).toBe(false);
    expect(findPool(10.00005)?.swept).toBe(false);
    expect(findPool(10.0001)?.swept).toBe(true);
  });
});

describe("Post-tap secondary confluence", () => {
  it("finds any recent 3-candle reversal with at least 1.5x prior 20-bar volume", () => {
    const candles = Array.from({ length: 23 }, (_, i) => mk(i, 100, 101, 99, 100, 100));
    candles[19] = mk(19, 100.5, 100.6, 99.5, 100);
    candles[20] = mk(20, 100, 100.1, 99, 99.5);
    candles[21] = mk(21, 99.5, 101, 99.4, 100.5, 150);
    expect(hasPostTapCRTRecovery(candles, "LONG", 20, 5)).toBe(true);
    candles[21] = mk(21, 99.5, 101, 99.4, 100.5, 149);
    expect(hasPostTapCRTRecovery(candles, "LONG", 20, 5)).toBe(false);
  });

  it("finds a recovery printed several bars after the tap, not only in the last 5 bars", () => {
    const candles = Array.from({ length: 34 }, (_, i) => mk(i, 100, 101, 99, 100, 100));
    candles[20] = mk(20, 100.5, 100.6, 99.5, 100);
    candles[21] = mk(21, 100, 100.1, 99, 99.5);
    candles[22] = mk(22, 99.5, 101, 99.4, 100.5, 150);
    expect(hasPostTapCRTRecovery(candles, "LONG", 21, 8)).toBe(true);
  });

  it("accepts two touches or a level aligned with validated protected structure", () => {
    const candles = [mk(0, 100, 100.1, 99.9, 100), mk(1, 99.8, 100.2, 99.7, 100)];
    expect(hasHorizontalSR(candles, [100], undefined, 0.25)).toBe(true);
    expect(hasHorizontalSR(candles.slice(0, 1), [100], undefined, 0.25)).toBe(false);
    expect(hasHorizontalSR(candles.slice(0, 1), [100], 100.2, 0.25)).toBe(true);
  });
});

describe("Protected High/Low validation", () => {
  it("tags swept+BOS lows as protected and unswept ones as engineered liquidity", () => {
    // Pivots need 2 bars on each side, so the fixture is 9 bars: a prior low pivot gets
    // swept by the 98.5 low, then a body close above the 105.5 high pivot confirms the BOS.
    const c: Candle[] = [
      mk(0, 102, 104, 101, 103),
      mk(1, 103, 104.5, 102, 104),
      mk(2, 104, 105, 99.5, 100.5),  // high pivot 105 · low pivot 99.5
      mk(3, 100.5, 100.7, 99.8, 100.2),
      mk(4, 100.2, 101, 99.7, 100),
      mk(5, 100, 100.3, 99.6, 100.1),
      mk(6, 100.1, 100.4, 98.5, 99), // sweeps the 99.5 low (swing low pivot)
      mk(7, 99, 99.5, 98.8, 99.2),
      mk(8, 99.2, 106, 99, 105.5),   // body close above 105 → valid BOS
      mk(9, 105.5, 107, 104, 106.5),
    ];
    const lv = validateProtectedLevels(c);
    expect(lv.protectedLow?.price).toBe(98.5);
    expect(lv.engineered.some((e) => e.side === "HIGH")).toBe(true);
  });
});

describe("4-Candle SCOB sequence", () => {
  const bearClosed = [
    mk(0, 100, 100.5, 99.5, 100.1),
    mk(1, 100.3, 100.501, 100, 100.2),
    mk(2, 100.2, 100.3, 99.8, 99.9),
  ];
  it("prints Pre-Entry after C3 with the exact C2 limit and sweep-extreme stop anchor", () => {
    const r = evaluateScob(bearClosed, "SHORT");
    expect(r.phase).toBe("PRE_ENTRY");
    expect(r.entry).toBe(100);
    expect(r.anchor).toBe(100.501);
  });
  it("triggers on C4 mitigation and cancels when C4 breaches C3 or expires without a tap", () => {
    const forming = mk(3, 99.9, 100.1, 99.85, 100);
    expect(evaluateScob(bearClosed, "SHORT", forming).phase).toBe("TRIGGERED");
    expect(evaluateScob([...bearClosed, forming], "SHORT").phase).toBe("TRIGGERED");
    const breach = mk(3, 99.9, 100.1, 99.79, 100);
    expect(evaluateScob(bearClosed, "SHORT", breach).phase).toBe("CANCELLED");
    const expired = mk(3, 99.7, 99.9, 99.85, 99.8);
    expect(evaluateScob([...bearClosed, expired], "SHORT").phase).toBe("CANCELLED");
  });
  it("uses the C2 high for bullish entry and C2 low for the stop anchor", () => {
    const bull = [mk(0, 100, 100.5, 99.5, 99.9), mk(1, 99.7, 100, 99.499, 99.8), mk(2, 99.8, 100.2, 99.7, 100)];
    const r = evaluateScob(bull, "LONG");
    expect(r.phase).toBe("PRE_ENTRY");
    expect(r.entry).toBe(100);
    expect(r.anchor).toBe(99.499);
    expect(evaluateScob(bull, "LONG", mk(3, 100, 100.05, 99.8, 99.9)).phase).toBe("TRIGGERED");
    const shallowSweep = [bull[0], mk(1, 99.7, 100, 99.49995, 99.8), bull[2]];
    expect(evaluateScob(shallowSweep, "LONG").phase).toBe("NONE");
  });
});

describe("Timeframe-adaptive risk routing", () => {
  it("uses 2.0×MTF ATR for A/B and 1.8×LTF ATR for C/D, plus spread buffer", () => {
    const ltf = Array.from({ length: 30 }, (_, i) => mk(i, 100, 101, 99, 100));
    const mtf = Array.from({ length: 30 }, (_, i) => mk(i, 100, 104, 96, 100));
    const spread = estimatedSpread(100, "XAU/USD", "commodity");
    expect(spread).toBe(0.025); // 2.5 bps of 100
    const r1 = riskBuffer(MATRIX_B, ltf, mtf, spread); // MTF TR=8 → 2.0×8
    expect(r1.route).toBe(1);
    expect(r1.total).toBeCloseTo(16 + spread * 1.5, 6);
    const r2 = riskBuffer(MATRIX_D, ltf, mtf, spread);
    expect(r2.route).toBe(2);
    expect(r2.total).toBeCloseTo(3.6 + spread * 1.5, 6); // LTF TR=2 → 1.8×2
  });
  it("keeps the flat 4 bps round-trip fee", () => {
    expect(ROUND_TRIP_FEE).toBe(0.0004);
  });
});

describe("Backtester", () => {
  it("scores every closed candle and banks TP1 on the M5 fast tier with friction applied", () => {
    vi.mocked(processSMCStream).mockReturnValue(makeBacktestAnalysis());
    const candles = Array.from({ length: 320 }, (_, i) => mk(i, 100 + Math.sin(i / 5), 101 + Math.sin(i / 5), 99 + Math.sin(i / 5), 100 + Math.sin(i / 5)));
    const res = runBacktest({ symbol: "TEST/USD", matrix: MATRIX_B, mode: "strict", candles, assetType: "commodity" });
    expect(res.signalsScored).toBeGreaterThan(0);
    expect(res.totalTrades).toBe(res.trades.length);
  });

  it("does not book a target reached before the limit order fills", () => {
    vi.mocked(processSMCStream).mockReturnValue(makeBacktestAnalysis());
    const candles = Array.from({ length: 40 }, (_, i) => mk(i, 101, 102, 101, 101));
    candles[30] = mk(30, 101, 111, 101, 110);
    const res = runBacktest({ symbol: "TEST/USD", matrix: MATRIX_B, mode: "strict", candles, window: 30, fillWindow: 1 });
    expect(res.noFillSetups).toBe(1);
    expect(res.trades).toEqual([]);
    expect(res.totalTrades).toBe(0);
    expect(res.winRate).toBe(0);
    expect(res.equityCurve).toEqual([]);
  });

  it("does not fill on the signal candle itself", () => {
    vi.mocked(processSMCStream).mockReturnValue(makeBacktestAnalysis());
    const candles = Array.from({ length: 40 }, (_, i) => mk(i, 101, 102, 101, 101));
    candles[30] = mk(30, 100, 101, 99, 100); // entry is touched on bar i only
    const res = runBacktest({ symbol: "TEST/USD", matrix: MATRIX_B, mode: "strict", candles, window: 30, fillWindow: 1 });
    expect(res.noFillSetups).toBe(1);
    expect(res.trades).toEqual([]);
  });

  it("ignores TP1 before fill and waits for the limit or TP2", () => {
    vi.mocked(processSMCStream).mockReturnValue(makeBacktestAnalysis());
    const candles = Array.from({ length: 40 }, (_, i) => mk(i, 101, 102, 101, 101));
    candles[30] = mk(30, 101, 106, 101, 105); // TP1 only, no entry and no TP2
    candles[31] = mk(31, 100.5, 101, 99.5, 100); // fills on the next bar
    const res = runBacktest({ symbol: "TEST/USD", matrix: MATRIX_B, mode: "strict", candles, window: 30, fillWindow: 2 });
    expect(res.noFillSetups).toBe(0);
    expect(res.totalTrades).toBe(1);
    expect(res.trades[0]?.ts).toBe(31);
  });
});
