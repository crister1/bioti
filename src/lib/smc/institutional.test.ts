// Bióti institutional upgrade — behavioural tests (no copy/styling assertions).
import { describe, expect, it, vi } from "vitest";
import type { AnalysisResult, Candle, Direction, POI } from "./types";
import { ALL_MATRICES, MATRIX_B, MATRIX_D, idmTrackingTimeframes } from "./matrix";
import {
  evaluateScob, evaluateSetup1, evaluateSetup2, estimatedSpread, idmSwept, isConfirmedIdmPivot, pipSize,
  riskBuffer, validateProtectedLevels, ROUND_TRIP_FEE,
} from "./institutional";
import { runBacktest } from "./backtest";
import { buildLiquidityPools, unsweptHtfPoolsBeyondSL } from "./liquidity";
import { bestZone, detectSMCZones } from "./zones";
import { hasHorizontalSR, hasPostTapCRTRecovery } from "./confluence";
import { fibLevel, validFibEntry } from "./fib";
import { processSMCStream, nearestDirectionalTarget } from "./pipeline";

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
    setupQuality: { grade: "B", status: "READY", score: 75, passedModules: 1, totalModules: 1, coreValid: true, poiValid: true, ltfConfirmed: true, confluenceQualified: true, reasons: [] },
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
      "M5/M15/M30", "M5/M15/1H", "M15/1H/4H", "M15/4H/1D",
    ]);
  });
  it("routes IDM scans per POI track", () => {
    expect(idmTrackingTimeframes(MATRIX_D, "DECISIONAL")).toEqual(["M15"]);
    expect(idmTrackingTimeframes(MATRIX_D, "EXTREME")).toEqual(["4H", "M15"]);
  });
});

describe("Strict IDM sweep tolerance (≥0.1 pip)", () => {
  it("requires a radius-2 confirmed swing and rejects a one-bar local fluctuation", () => {
    const candles = [mk(0, 100, 101, 99, 100), mk(1, 100, 101, 98, 100), mk(2, 100, 101, 97, 100), mk(3, 100, 101, 98, 100), mk(4, 100, 101, 96, 100)];
    // Index 2 is lower than its immediate neighbors but not the second prior bar.
    expect(isConfirmedIdmPivot(candles, 2, "LONG", 95, 105)).toBe(false);
    candles[0] = mk(0, 100, 101, 100, 100);
    candles[4] = mk(4, 100, 101, 99, 100);
    expect(isConfirmedIdmPivot(candles, 2, "LONG", 95, 105)).toBe(true);
    expect(isConfirmedIdmPivot(candles, 2, "SHORT", 95, 105)).toBe(false);
  });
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

describe("Last LTF POI tap stop anchor", () => {
  it("returns the last closed candle that overlaps the POI", async () => {
    const { lastPoiTapCandle } = await import("./institutional");
    const poi: POI = { ob: { high: 102, low: 101, mid: 101.5, direction: "LONG", ts: 0 }, status: "VALID_PROTECTED", label: "test" };
    const candles = [mk(1, 103, 104, 102.5, 103), mk(2, 102.5, 103, 101.8, 102.6), mk(3, 103, 104, 102.8, 103.5), mk(4, 102.8, 103, 101.2, 102.4)];
    expect(lastPoiTapCandle(candles, poi)?.ts).toBe(4);
    expect(lastPoiTapCandle(candles, poi, 4)).toBeUndefined();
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

describe("HTF-only protective liquidity beyond stop", () => {
  it("detects an unswept HTF swing pool beyond the stop", () => {
    const htf = [
      mk(0, 96, 98, 94, 96),
      mk(1, 96, 97, 92, 95),
      mk(2, 95, 96, 89, 94), // confirmed HTF SSL pivot below LONG stop
      mk(3, 94, 97, 93, 96),
      mk(4, 96, 98, 94, 97),
      mk(5, 97, 99, 95, 98),
    ];
    const beyond = unsweptHtfPoolsBeyondSL(htf, 90, "LONG");
    expect(beyond.some((pool) => pool.side === "SSL" && pool.price === 89 && !pool.swept)).toBe(true);
  });
});

describe("Setup lifecycle identity", () => {
  it("distinguishes a genuinely new inducement sweep on the same POI", async () => {
    const { setupLifecycleKey } = await import("./backtest");
    const base = {
      direction: "LONG" as const,
      setup2: false,
      poiTs: 100,
      poiHigh: 102,
      poiLow: 101,
      setup1IdmTf: "M5",
      setup1IdmTs: 200,
      setup1SweepTs: 210,
      sweepLevel: 100,
    };
    expect(setupLifecycleKey(base)).not.toBe(setupLifecycleKey({ ...base, setup1IdmTs: 220, setup1SweepTs: 230 }));
    expect(setupLifecycleKey(base)).toBe(setupLifecycleKey(base));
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

  it("uses the standard internal POI pullback pivot instead of an Entry A-proximity IDM", () => {
    const poiWithoutEntryAnchoredIdm: POI = {
      ob: { high: 102, low: 101, mid: 101.5, direction: "LONG", ts: 0 },
      fvg: { high: 102.5, low: 102, mid: 102.25, direction: "LONG", ts: 0 },
      status: "VALID_PROTECTED",
      label: "Protected Low",
    };
    const feed = [
      mk(0, 102.8, 103, 102.6, 102.8),
      mk(1, 102.5, 102.9, 102.2, 102.6), // IDM swing low above the LONG OB
      mk(2, 102.7, 102.9, 102.5, 102.8),
      mk(3, 102.4, 102.6, 102.19, 102.3), // strict sweep of the IDM
      mk(4, 101.8, 102.1, 101.5, 101.9), // later POI tap
    ];
    const result = evaluateSetup1([{ tf: "M15", candles: feed }], poiWithoutEntryAnchoredIdm, "LONG");
    expect(result.state).toBe("AWAITING_LTF_CONFIRMATION");
    expect(result.idm).toBe(102.2);
    expect(result.idmTs).toBe(1);
    expect(result.sweepTs).toBe(3);
    expect(result.poiTapTs).toBe(4);
  });

  it("invalidates a swept-and-tapped Setup 1 when the POI later closes through its far boundary", () => {
    const feed = [
      mk(0, 102.8, 103, 102.6, 102.8),
      mk(1, 102.5, 102.9, 102.2, 102.6),
      mk(2, 102.7, 102.9, 102.5, 102.8),
      mk(3, 102.4, 102.6, 102.19, 102.3),
      mk(4, 101.8, 102.1, 101.5, 101.9),
      mk(5, 101.2, 101.4, 100.7, 100.9),
      mk(6, 101.7, 102.1, 101.4, 101.8),
    ];
    const result = evaluateSetup1([{ tf: "M15", candles: feed }], poi, "LONG");
    expect(result.state).toBe("TRACKING");
    expect(result.poiTapTs).toBeUndefined();
    expect(result.detail).toContain("POI subsequently invalidated");
  });

  it("rejects a lifecycle when the POI is already broken on the would-be sweep candle", () => {
    const feed = [
      mk(0, 102.8, 103, 102.6, 102.8),
      mk(1, 102.5, 102.9, 102.2, 102.6),
      mk(2, 102.7, 102.9, 102.5, 102.8),
      // This candle reaches below the IDM but also body-closes beyond the POI.
      // POI invalidation takes precedence; this cannot qualify as a valid sweep.
      mk(3, 102.4, 102.6, 100.8, 100.9),
      mk(4, 101.8, 102.1, 101.5, 101.9),
    ];
    const result = evaluateSetup1([{ tf: "M15", candles: feed }], poi, "LONG");
    expect(result.state).toBe("TRACKING");
    expect(result.sweepTs).toBeUndefined();
    expect(result.poiTapTs).toBeUndefined();
    expect(result.detail).toContain("POI subsequently invalidated");
  });

  it("does not accept a POI tap on the same candle that sweeps the IDM", () => {
    const feed = [
      mk(0, 102.8, 103, 102.6, 102.8),
      mk(1, 102.5, 102.9, 102.2, 102.6),
      mk(2, 102.7, 102.9, 102.5, 102.8),
      mk(3, 102.4, 102.6, 101.5, 101.9),
    ];
    const result = evaluateSetup1([{ tf: "M15", candles: feed }], poi, "LONG");
    expect(result.state).toBe("TRACKING");
    expect(result.poiTapTs).toBeUndefined();
  });
  it("rejects an IDM lifecycle when the supplied POI is not the active direction-matched protected POI", () => {
    const feed = [
      mk(0, 101.8, 102, 101.6, 101.8),
      mk(1, 101.5, 101.9, 101.2, 101.6),
      mk(2, 101.8, 102, 101.5, 101.8),
      mk(3, 101.8, 102, 101.19, 101.7),
      mk(4, 101.8, 102.1, 101.5, 101.9),
    ];
    const wrongDirection = { ...poi, ob: { ...poi.ob, direction: "SHORT" as const } };
    expect(evaluateSetup1([{ tf: "M5", candles: feed }], wrongDirection, "LONG").state).toBe("TRACKING");
    expect(evaluateSetup1([{ tf: "M5", candles: feed }], { ...poi, status: "INVALID" as POI["status"] }, "LONG").state).toBe("TRACKING");
  });

  it("requires LONG inducement above the OB and SHORT inducement below the OB", () => {
    const longPoi: POI = {
      ob: { high: 102, low: 101, mid: 101.5, direction: "LONG", ts: 0 },
      status: "VALID_PROTECTED", label: "Protected Low",
    };
    const longValid = [
      mk(0, 102.7, 102.9, 102.5, 102.7),
      mk(1, 102.5, 102.8, 102.2, 102.6), // IDM swing low above the LONG OB
      mk(2, 102.7, 102.9, 102.4, 102.8),
      mk(3, 102.4, 102.6, 102.19, 102.3), // sweep the IDM
      mk(4, 101.8, 102.1, 101.5, 101.9), // return to the OB
    ];
    const longResult = evaluateSetup1([{ tf: "M5", candles: longValid }], longPoi, "LONG");
    expect(longResult.state).toBe("AWAITING_LTF_CONFIRMATION");
    expect(longResult.idm).toBe(102.2);

    const shortPoi: POI = {
      ob: { high: 102, low: 101, mid: 101.5, direction: "SHORT", ts: 0 },
      status: "VALID_PROTECTED", label: "Protected High",
    };
    const shortValid = [
      mk(0, 100.3, 100.5, 100.1, 100.3),
      mk(1, 100.4, 100.8, 100.2, 100.5), // IDM swing high below the SHORT OB
      mk(2, 100.3, 100.6, 100.1, 100.4),
      mk(3, 100.4, 100.81, 100.2, 100.7), // sweep the IDM
      mk(4, 101.2, 101.5, 100.9, 101.1), // return to the OB
    ];
    const shortResult = evaluateSetup1([{ tf: "M5", candles: shortValid }], shortPoi, "SHORT");
    expect(shortResult.state).toBe("AWAITING_LTF_CONFIRMATION");
    expect(shortResult.idm).toBe(100.8);

    // Classify the confirmed swing against the broader macro range equilibrium.
    expect(evaluateSetup1([{ tf: "M5", candles: longValid }], longPoi, "LONG", {
      high: 110, low: 100,
    }).state).toBe("AWAITING_LTF_CONFIRMATION"); // IDM 102.2 is discount.
    expect(evaluateSetup1([{ tf: "M5", candles: longValid }], longPoi, "LONG", {
      high: 110, low: 90,
    }).state).toBe("TRACKING"); // IDM 102.2 is premium.
    expect(evaluateSetup1([{ tf: "M5", candles: shortValid }], shortPoi, "SHORT", {
      high: 110, low: 90,
    }).state).toBe("AWAITING_LTF_CONFIRMATION"); // IDM 100.8 is premium.
    expect(evaluateSetup1([{ tf: "M5", candles: shortValid }], shortPoi, "SHORT", {
      high: 120, low: 100,
    }).state).toBe("TRACKING"); // IDM 100.8 is discount.

    // A short IDM above its OB is invalid geometry and cannot qualify.
    const wrongSide = shortValid.map((c, i) => i === 1
      ? mk(1, 102.2, 102.8, 102.1, 102.5)
      : c);
    expect(evaluateSetup1([{ tf: "M5", candles: wrongSide }], shortPoi, "SHORT").state).toBe("TRACKING");
  });
  it("continues to later IDM pivots when an earlier pivot remains unswept", () => {
    const feed = [
      mk(0, 102.8, 103, 102.6, 102.8),
      mk(1, 102.5, 102.9, 102.2, 102.6), // first IDM, unswept
      mk(2, 102.8, 103, 102.5, 102.8),
      mk(3, 102.7, 103, 102.55, 102.7),
      mk(4, 102.8, 103, 102.6, 102.8),
      mk(5, 102.5, 102.9, 102.3, 102.6), // later IDM
      mk(6, 102.8, 103, 102.5, 102.8),
      mk(7, 102.8, 103, 102.29, 102.7), // sweep later IDM
      mk(8, 101.8, 102.1, 101.5, 101.9), // subsequent POI tap
    ];
    const result = evaluateSetup1([{ tf: "M5", candles: feed }], poi, "LONG");
    expect(result.state).toBe("AWAITING_LTF_CONFIRMATION");
    expect(result.idm).toBe(102.3); expect(result.idmTs).toBe(5);
    expect(result.sweepTs).toBe(7); expect(result.poiTapTs).toBe(8);
  });
  it("finds a valid instructional IDM pivot formed more than 12 bars after the POI origin", () => {
    const feed = Array.from({ length: 16 }, (_, i) =>
      mk(i, 102.8, 103, 102.5, 102.8)
    );
    feed[13] = mk(13, 102.5, 102.9, 102.2, 102.6); // late IDM above the LONG OB
    feed[14] = mk(14, 102.4, 102.6, 102.19, 102.3); // strict sweep
    feed[15] = mk(15, 101.8, 102.1, 101.5, 101.9); // later POI tap
    const result = evaluateSetup1([{ tf: "M15", candles: feed }], poi, "LONG");
    expect(result.state).toBe("AWAITING_LTF_CONFIRMATION");
    expect(result.idm).toBe(102.2);
    expect(result.idmTs).toBe(13);
    expect(result.sweepTs).toBe(14);
    expect(result.poiTapTs).toBe(15);
  });

  it("uses each native timeframe's own internal IDM instead of reusing an HTF pivot", () => {
    const mtf = [
      mk(0, 102.8, 103, 102.5, 102.8),
      mk(1, 102.5, 102.9, 102.2, 102.6), // MTF IDM above the LONG OB
      mk(2, 102.7, 102.9, 102.5, 102.8),
      mk(3, 102.8, 103, 102.21, 102.7), // no MTF sweep
      mk(4, 102.8, 103, 102.5, 102.9),
    ];
    const ltf = [
      mk(0, 102.8, 103, 102.5, 102.8),
      mk(1, 102.6, 102.9, 102.4, 102.6), // LTF IDM above the LONG OB
      mk(2, 102.7, 102.9, 102.5, 102.8),
      mk(3, 102.8, 103, 102.389, 102.7), // sweep LTF IDM only
      mk(4, 101.8, 102.1, 101.5, 101.9), // subsequent POI tap
    ];
    const result = evaluateSetup1([
      { tf: "M15", candles: mtf },
      { tf: "M5", candles: ltf },
    ], { ...poi, inducementPrice: 100, inducementTs: 0 }, "LONG");
    expect(result.state).toBe("AWAITING_LTF_CONFIRMATION");
    expect(result.idmTf).toBe("M5");
    expect(result.idm).toBe(102.4);
    expect(result.idmTs).toBe(1);
    expect(result.sweepTs).toBe(3);
  });

  it("accepts Setup 1 only when the IDM is swept by at least 0.1 pip with a POI wick tap", () => {
    const validFeed = [
      mk(0, 102.5, 103, 102.4, 102.5),
      mk(1, 102.5, 102.8, 102.2, 102.6),      // inducement pivot above the OB
      mk(2, 102.8, 103, 102.5, 102.7),
      mk(3, 102.8, 103, 102.19, 102.5), // inducement sweep
      mk(4, 101.8, 102.2, 101.5, 101.9),  // later POI interaction
    ];
    const valid = evaluateSetup1([{ tf: "M5", candles: validFeed }], poi, "LONG");
    expect(valid.state).toBe("AWAITING_LTF_CONFIRMATION");
    expect(valid.idmTs).toBe(1);
    expect(valid.sweepTs).toBe(3);
    expect(valid.poiTapTs).toBe(4);

    const shallowFeed = [
      mk(0, 102.5, 103, 102.4, 102.5),
      mk(1, 102.5, 102.8, 102.2, 102.6),
      mk(2, 102.8, 103, 102.5, 102.7),
      mk(3, 102.8, 103, 102.1995, 102.5),
      mk(4, 101.8, 102.2, 101.5, 101.9),
    ];
    expect(evaluateSetup1([{ tf: "M5", candles: shallowFeed }], poi, "LONG").state).toBe("TRACKING");
  });

  it("does not reuse a liquidity sweep that occurred before the actual IDM pivot", () => {
    const timestampedPoi: POI = { ...poi, inducementTs: 2 };
    const feed = [
      mk(0, 102.5, 103, 102.4, 102.5),
      mk(1, 102.5, 102.8, 102.199, 102.6), // earlier sweep must not count
      mk(2, 102.5, 102.8, 102.2, 102.6),    // IDM pivot
      mk(3, 102.8, 103, 102.19, 102.5), // valid later sweep
      mk(4, 101.8, 102.2, 101.5, 101.9), // subsequent POI tap
    ];
    const result = evaluateSetup1([{ tf: "M5", candles: feed }], timestampedPoi, "LONG");
    expect(result.state).toBe("AWAITING_LTF_CONFIRMATION");
    expect(result.idmTs).toBe(2);
    expect(result.sweepTs).toBe(3);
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

  it("does not reject a valid setup because price is more than 3 ATR from the POI", () => {
    expect(isPoiInReach(100, 103, 1)).toBe(true);
    expect(isPoiInReach(100, 110, 1)).toBe(true);
    expect(isPoiInReach(100, 110, 1, false)).toBe(true);
    expect(passesLoadingZoneGate(true, true, false)).toBe(true);
    expect(passesLoadingZoneGate(true, false, false)).toBe(false);
    expect(passesLoadingZoneGate(false, true, true)).toBe(false);
  });

  it("requires both entry Fib and live market zone to align directionally", () => {
    expect(isPremiumDiscountAligned("LONG", true, "DISCOUNT")).toBe(true);
    expect(isPremiumDiscountAligned("LONG", true, "PREMIUM")).toBe(false);
    expect(isPremiumDiscountAligned("SHORT", true, "DISCOUNT")).toBe(false);
    expect(isPremiumDiscountAligned("SHORT", true, "PREMIUM")).toBe(true);
    expect(isPremiumDiscountAligned("SHORT", false, "PREMIUM")).toBe(false);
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
      .toEqual({ conservative: 103, aggressive: 102.5 });
    expect(resolveLtfEntryLevels({ trigger: "NONE", poi: entryPoi, zone, lastClose: 102 }))
       .toEqual({ conservative: 101, aggressive: 102.25 });
    const shortEntryPoi = { ...entryPoi, ob: { ...entryPoi.ob, direction: "SHORT" as const } };
    expect(resolveLtfEntryLevels({ trigger: "NONE", poi: shortEntryPoi, zone: null, lastClose: 102 }))
       .toEqual({ conservative: 102, aggressive: 102.25 });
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

describe("Independent OHLC confluence modules", () => {
  it("recognizes CRT range sweep and recovery without using volume averages", () => {
    const candles = [
      mk(0, 100, 101, 99, 100), mk(1, 100, 101, 99, 100),
      mk(2, 100, 101, 99, 100), mk(3, 100, 101, 99, 100),
      mk(4, 100, 101, 99, 100), mk(5, 100, 101, 99, 100),
      mk(6, 99.5, 101.5, 98.5, 101.2),
    ];
    expect(hasPostTapCRTRecovery(candles, "LONG", 5, 3)).toBe(true);
    candles[6] = mk(6, 99.5, 101.5, 98.5, 99.8);
    expect(hasPostTapCRTRecovery(candles, "LONG", 5, 3)).toBe(false);
  });

  it("requires two distinct horizontal-level rejection episodes or a validated protected level", () => {
    const candles = [
      mk(0, 100, 100.1, 99.9, 100),
      mk(1, 101, 101.2, 100.8, 101),
      mk(2, 99.8, 100.2, 99.7, 100),
    ];
    expect(hasHorizontalSR(candles, [100], undefined, 0.25)).toBe(true);
    expect(hasHorizontalSR(candles.slice(0, 1), [100], undefined, 0.25)).toBe(false);
    expect(hasHorizontalSR(candles.slice(0, 1), [100], 100.2, 0.25)).toBe(true);
  });
});

describe("Protected High/Low validation", () => {
  it("matches the original scan semantics across deterministic mixed candle histories", () => {
    // The optimized range index is required to be behavior-identical to the former
    // candle-by-candle scans, including strict close-through and 0.1-pip boundaries.
    const makeHistory = (seed: number): Candle[] => {
      let state = seed >>> 0;
      const rand = () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 0x100000000;
      };
      let price = 100;
      return Array.from({ length: 90 }, (_, i) => {
        const move = (rand() - 0.5) * 2.4;
        const open = price;
        const close = open + move;
        const high = Math.max(open, close) + rand() * 0.8;
        const low = Math.min(open, close) - rand() * 0.8;
        price = close;
        return mk(i * 60_000, open, high, low, close);
      });
    };
    for (let seed = 1; seed <= 30; seed++) {
      const history = makeHistory(seed);
      // Oracle: retain the original nested-scan implementation for exact result comparison.
      const swings = (side: "LOW" | "HIGH") => {
        const out: number[] = [];
        for (let i = 2; i < history.length - 2; i++) {
          const v = side === "LOW" ? history[i].low : history[i].high;
          const before1 = side === "LOW" ? history[i - 1].low : history[i - 1].high;
          const before2 = side === "LOW" ? history[i - 2].low : history[i - 2].high;
          const after1 = side === "LOW" ? history[i + 1].low : history[i + 1].high;
          const after2 = side === "LOW" ? history[i + 2].low : history[i + 2].high;
          if (side === "LOW" ? v < before1 && v < before2 && v < after1 && v < after2 : v > before1 && v > before2 && v > after1 && v > after2) out.push(i);
        }
        return out;
      };
      const tol = 0.1 * pipSize(history.at(-1)!.close);
      const prevBefore = (arr: number[], idx: number) => arr.filter((v) => v < idx).at(-1) ?? -1;
      const expected: ReturnType<typeof validateProtectedLevels> = { engineered: [] };
      for (const side of ["LOW", "HIGH"] as const) {
        const pivots = swings(side);
        const opposite = swings(side === "LOW" ? "HIGH" : "LOW");
        const ext = (candle: Candle) => side === "LOW" ? candle.low : candle.high;
        const beyond = (a: number, b: number) => side === "LOW" ? b - a >= tol : a - b >= tol;
        const protectedLevels: import("./institutional").StructuralLevel[] = [];
        const bosOrigins: import("./institutional").StructuralLevel[] = [];
        for (const pi of pivots) {
          const tip = ext(history[pi]);
          let swept = false;
          for (const qi of pivots) {
            if (qi >= pi) break;
            const pool = ext(history[qi]);
            if (!beyond(tip, pool) && Math.abs(tip - pool) > tol * 2) continue;
            let taken = false;
            for (let k = qi + 1; k < pi; k++) if (beyond(ext(history[k]), pool)) { taken = true; break; }
            if (taken) continue;
            for (let k = pi; k < Math.min(history.length, pi + 4); k++) {
              if (side === "LOW" ? history[k].close > pool : history[k].close < pool) { swept = true; break; }
            }
            if (swept) break;
          }
          const oi = prevBefore(opposite, pi);
          if (!swept && oi >= 0) {
            for (let k = oi + 1; k < pi; k++) {
              const pool = ext(history[k]);
              if (!beyond(tip, pool)) continue;
              for (let m = pi; m < Math.min(history.length, pi + 4); m++) {
                if (side === "LOW" ? history[m].close > pool : history[m].close < pool) { swept = true; break; }
              }
              if (swept) break;
            }
          }
          let bos = false;
          if (oi >= 0) {
            const level = side === "LOW" ? history[oi].high : history[oi].low;
            for (let j = pi + 1; j < history.length; j++) {
              if (beyond(ext(history[j]), tip)) break;
              if (side === "LOW" ? history[j].close > level : history[j].close < level) { bos = true; break; }
            }
          }
          const item: import("./institutional").StructuralLevel = {
            price: tip, index: pi, ts: history[pi].ts, side,
            tag: swept && bos ? (side === "LOW" ? "PROTECTED_LOW" : "PROTECTED_HIGH") : "ENGINEERED_LIQUIDITY",
            idmTarget: !(swept && bos),
          };
          if (swept && bos) protectedLevels.push(item);
          else expected.engineered.push(item);
          if (bos) bosOrigins.push(item);
        }
        const intact = (items: typeof protectedLevels) => items.filter((item) =>
          !history.slice(item.index + 1).some((bar) => side === "LOW" ? bar.close < item.price : bar.close > item.price)
        );
        const p = intact(protectedLevels).at(-1);
        const b = intact(bosOrigins).at(-1);
        const active = p && b ? (p.index >= b.index ? p : b) : p ?? b;
        if (active) {
          expected.engineered = expected.engineered.filter((item) => item.index !== active.index);
          const result = { ...active, tag: side === "LOW" ? "PROTECTED_LOW" as const : "PROTECTED_HIGH" as const, idmTarget: false };
          if (side === "LOW") expected.protectedLow = result;
          else expected.protectedHigh = result;
        }
      }
      expect(validateProtectedLevels(history)).toEqual(expected);
    }
  });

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
  it("requires the exact C2 candle to overlap the active POI", () => {
    // The bearish C2 range is 100.000–100.501.
    expect(evaluateScob(bearClosed, "SHORT", undefined, { high: 100.1, low: 99.9 }).phase).toBe("PRE_ENTRY");
    expect(evaluateScob(bearClosed, "SHORT", undefined, { high: 102, low: 101 }).phase).toBe("NONE");
    expect(evaluateScob(bearClosed, "SHORT", undefined, { high: 102, low: 101 }).reason).toContain("C2 did not tap");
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
  it("uses 2.5×LTF ATR for A/B and 2.3×LTF ATR for C/D, plus spread buffer", () => {
    const ltf = Array.from({ length: 30 }, (_, i) => mk(i, 100, 101, 99, 100));
    const mtf = Array.from({ length: 30 }, (_, i) => mk(i, 100, 104, 96, 100));
    const spread = estimatedSpread(100, "XAU/USD", "commodity");
    expect(spread).toBe(0.025); // 2.5 bps of 100
    const r1 = riskBuffer(MATRIX_B, ltf, mtf, spread); // LTF TR=2 → 2.5×2
    expect(r1.route).toBe(1);
    expect(r1.atrReference).toBeCloseTo(2, 6);
    expect(r1.atrTimeframe).toBe("M15");
    expect(r1.atrBuffer).toBeCloseTo(5, 6);
    expect(r1.total).toBeCloseTo(5 + spread * 1.5, 6);
    const r2 = riskBuffer(MATRIX_D, ltf, mtf, spread);
    expect(r2.route).toBe(2);
    expect(r2.atrReference).toBeCloseTo(2, 6);
    expect(r2.atrTimeframe).toBe("M15");
    expect(r2.atrBuffer).toBeCloseTo(4.6, 6);
    expect(r2.total).toBeCloseTo(4.6 + spread * 1.5, 6);
  });
  it("keeps the flat 4 bps round-trip fee", () => {
    expect(ROUND_TRIP_FEE).toBe(0.0004);
  });
});

describe("Backtester", () => {
  it("validates stop geometry against the matrix-routed ATR while retaining the LTF equivalent", () => {
    vi.mocked(processSMCStream).mockReturnValue({
      ...makeBacktestAnalysis(),
      stopAtr14: 5,
      stopAtrTimeframe: "M15",
    });
    const candles = Array.from({ length: 40 }, (_, i) => mk(i, 101, 102, 101, 101));
    const res = runBacktest({ symbol: "TEST/USD", matrix: MATRIX_B, mode: "strict", candles, window: 30 });
    expect(res.rejectedStopGeometry).toBe(0);
    expect(res.setupDiagnostics[0]?.stopDistanceAtr).toBeCloseTo(2, 6);
    expect(res.setupDiagnostics[0]?.stopDistanceLtfAtr).toBeCloseTo(10, 6);
    expect(res.setupDiagnostics[0]?.stopAtrTimeframe).toBe("M15");
  });

  it("does not reject structurally valid stops solely for exceeding 3 ATR", () => {
    vi.mocked(processSMCStream).mockReturnValue({
      ...makeBacktestAnalysis(),
      stopAtr14: 1,
      stopAtrTimeframe: "M15",
    });
    const candles = Array.from({ length: 40 }, (_, i) => mk(i, 101, 102, 101, 101));
    const res = runBacktest({ symbol: "TEST/USD", matrix: MATRIX_B, mode: "strict", candles, window: 30 });
    expect(res.rejectedStopGeometry).toBe(0);
    expect(res.setupDiagnostics[0]?.stopDistanceAtr).toBeCloseTo(10, 6);
    expect(res.setupDiagnostics[0]?.status).not.toBe("REJECTED_STOP_GEOMETRY");
  });

  it("still rejects stops below the 0.5 ATR minimum", () => {
    vi.mocked(processSMCStream).mockReturnValue({
      ...makeBacktestAnalysis(),
      stopAtr14: 30,
      stopAtrTimeframe: "M15",
    });
    const candles = Array.from({ length: 40 }, (_, i) => mk(i, 101, 102, 101, 101));
    const res = runBacktest({ symbol: "TEST/USD", matrix: MATRIX_B, mode: "strict", candles, window: 30 });
    expect(res.rejectedStopGeometry).toBe(1);
    expect(res.setupDiagnostics[0]?.status).toBe("REJECTED_STOP_GEOMETRY");
    expect(res.setupDiagnostics[0]?.detail).toContain("minimum 0.5");
  });

  it("allows targets beyond 8 ATR when the net reward still meets 1.5R", () => {
    vi.mocked(processSMCStream).mockReturnValue({
      ...makeBacktestAnalysis(),
      tp2: 120,
    });
    const candles = Array.from({ length: 40 }, (_, i) => mk(i, 101, 102, 101, 101));
    const res = runBacktest({ symbol: "TEST/USD", matrix: MATRIX_B, mode: "strict", candles, window: 30 });
    expect(res.rejectedTargetReward).toBe(0);
    expect(res.setupDiagnostics[0]?.targetDistanceAtr).toBeGreaterThan(8);
    expect(res.setupDiagnostics[0]?.grossTargetR).toBeCloseTo(2, 6);
    expect(res.setupDiagnostics[0]?.status).not.toBe("REJECTED_TARGET_REWARD");
  });

  it("allows targets when net reward is at least 1R", () => {
    vi.mocked(processSMCStream).mockReturnValue({
      ...makeBacktestAnalysis(),
      tp2: 112,
    });
    const candles = Array.from({ length: 40 }, (_, i) => mk(i, 101, 102, 101, 101));
    const res = runBacktest({ symbol: "TEST/USD", matrix: MATRIX_B, mode: "strict", candles, window: 30 });
    const diagnostic = res.setupDiagnostics[0];
    expect(res.rejectedTargetReward).toBe(0);
    expect((diagnostic?.grossTargetR ?? 0) - (diagnostic?.frictionR ?? 0)).toBeGreaterThanOrEqual(1);
    expect(diagnostic?.status).not.toBe("REJECTED_TARGET_REWARD");
  });

  it("still rejects targets whose net reward is below 1R", () => {
    vi.mocked(processSMCStream).mockReturnValue({
      ...makeBacktestAnalysis(),
      tp2: 109,
    });
    const candles = Array.from({ length: 40 }, (_, i) => mk(i, 101, 102, 101, 101));
    const res = runBacktest({ symbol: "TEST/USD", matrix: MATRIX_B, mode: "strict", candles, window: 30 });
    expect(res.rejectedTargetReward).toBe(1);
    expect(res.setupDiagnostics[0]?.status).toBe("REJECTED_TARGET_REWARD");
    expect(res.setupDiagnostics[0]?.detail).toContain("minimum 1R");
  });

  it("scores every closed candle and banks TP1 on the M5 fast tier with friction applied", () => {
    vi.mocked(processSMCStream).mockReturnValue(makeBacktestAnalysis());
    const candles = Array.from({ length: 320 }, (_, i) => mk(i, 100 + Math.sin(i / 5), 101 + Math.sin(i / 5), 99 + Math.sin(i / 5), 100 + Math.sin(i / 5)));
    const res = runBacktest({ symbol: "TEST/USD", matrix: MATRIX_B, mode: "strict", candles, assetType: "commodity" });
    expect(res.signalsScored).toBeGreaterThan(0);
    expect(res.totalTrades).toBe(res.trades.length);
  });

  it("banks the full position at TP1 on both M5 fast matrices", () => {
    vi.mocked(processSMCStream).mockReturnValue(makeBacktestAnalysis());
    for (const matrix of [MATRIX_B, { ...MATRIX_B, name: "A" as const, htf: "M30" as const }]) {
      const candles = Array.from({ length: 40 }, (_, i) => mk(i, 101, 102, 101, 101));
      candles[30] = mk(30, 100, 106, 99, 105); // fills and reaches TP1
      const res = runBacktest({ symbol: "TEST/USD", matrix, mode: "strict", candles, window: 30, fillWindow: 1 });
      expect(res.totalTrades).toBe(1);
      expect(res.trades[0]?.exitReason).toBe("TP1");
      expect(res.trades[0]?.hitTP1).toBe(true);
      expect(res.trades[0]?.tp1Touched).toBe(true);
      expect(res.trades[0]?.tp1PartialR).toBe(0);
      expect(res.trades[0]?.exit).toBe(105);
      expect(res.trades[0]?.r).toBeCloseTo(0.5 - (res.trades[0]?.frictionR ?? 0), 6);
    }
  });

  it("keeps partial TP1 scale-out and breakeven runner management on M15 matrices", () => {
    vi.mocked(processSMCStream).mockReturnValue(makeBacktestAnalysis());
    const candles = Array.from({ length: 40 }, (_, i) => mk(i, 101, 102, 101, 101));
    candles[30] = mk(30, 100, 106, 99, 105); // fill + TP1
    candles[31] = mk(31, 100.5, 101, 99.5, 100); // remaining half reaches breakeven
    const res = runBacktest({ symbol: "TEST/USD", matrix: { name: "C", label: "Swing Momentum", ltf: "M15", mtf: "1H", htf: "4H" }, mode: "strict", candles, window: 30, fillWindow: 1 });
    expect(res.totalTrades).toBe(1);
    expect(res.trades[0]?.exitReason).toBe("BE_AFTER_TP1");
    expect(res.trades[0]?.tp1PartialR).toBeCloseTo(0.25, 6);
    expect(res.trades[0]?.realizedGrossR).toBeCloseTo(0.25, 6);
    expect(res.trades[0]?.hitTP1).toBe(false);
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


describe("OB / SL / TP placement", () => {
  it("selects the nearest valid opposing liquidity target for both directions", () => {
    expect(nearestDirectionalTarget([120, 108, 115], 100, "LONG", 5)).toBe(108);
    expect(nearestDirectionalTarget([80, 92, 85], 100, "SHORT", 5)).toBe(92);
  });

  it("does not select a target that is too close to meet the minimum reward distance", () => {
    expect(nearestDirectionalTarget([103, 108, 115], 100, "LONG", 5)).toBe(108);
    expect(nearestDirectionalTarget([97, 92, 85], 100, "SHORT", 5)).toBe(92);
  });

  it("returns null when no correctly-sided target meets the minimum distance", () => {
    expect(nearestDirectionalTarget([99, 102, 104], 100, "LONG", 5)).toBeNull();
    expect(nearestDirectionalTarget([101, 98, 96], 100, "SHORT", 5)).toBeNull();
  });
});
