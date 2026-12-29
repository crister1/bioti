import { afterEach, describe, expect, it, vi } from "vitest";
import { assessPattern, buildPatternOutcomes, loadPatternOutcomes, patternFingerprint, patternMemoryStorageKey, savePatternOutcomes, type PatternOutcome, type PatternScope, type PatternSignature } from "./pattern-memory";
import type { BacktestTrade } from "./backtest";
const signature: PatternSignature = { direction: "LONG", setupModel: "SETUP_1_INDUCED_OB", poiType: "DECISIONAL", ltfConfirmation: "CHOCH", entryPdZone: "DISCOUNT", htfPdQualified: true };
const scope: PatternScope = { symbol: "BTCUSDT", matrix: "A", mode: "strict", source: "BACKTEST" };
const outcomes = (wins: number, losses: number, overrides: Partial<PatternScope> = {}): PatternOutcome[] =>
  Array.from({ length: wins + losses }, (_, i) => ({ ...scope, ...overrides, id: String(i), ts: i + 1, signature, outcome: i < wins ? "WIN" : "LOSS" }));
describe("Pattern Memory authorization", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("persists resolved outcomes across loads and merges repeated backtest runs", () => {
    const store = new Map<string, string>();
    const localStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
    };
    vi.stubGlobal("window", { localStorage });

    const firstRun = outcomes(2, 0);
    savePatternOutcomes(scope, firstRun);
    expect(loadPatternOutcomes(scope)).toEqual(firstRun);

    const secondRun: PatternOutcome[] = [
      { ...firstRun[0] },
      { ...scope, id: "later-win", ts: 3, signature, outcome: "WIN" },
    ];
    savePatternOutcomes(scope, secondRun);
    const loaded = loadPatternOutcomes(scope);
    expect(loaded).toHaveLength(3);
    expect(assessPattern(signature, loaded, 100, scope)).toMatchObject({
      decision: "APPROVED", wins: 3, losses: 0, resolved: 3,
    });
    expect(patternMemoryStorageKey(scope)).not.toBe(patternMemoryStorageKey({ ...scope, matrix: "B" }));
  });

  it("keeps the first resolved outcome when an overlapping replay conflicts", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => { store.set(key, value); },
      },
    });
    const original: PatternOutcome = { ...scope, id: "same-setup", ts: 50, signature, outcome: "WIN" };
    const conflictingReplay: PatternOutcome = { ...original, ts: 55, outcome: "LOSS" };

    savePatternOutcomes(scope, [original]);
    savePatternOutcomes(scope, [conflictingReplay]);

    expect(loadPatternOutcomes(scope)).toEqual([original]);
  });

  it("rejects non-BACKTEST evidence even when passed directly to assessment", () => {
    const invalidSource = outcomes(3, 0).map((item) => ({
      ...item,
      source: "LIVE" as PatternOutcome["source"],
    }));
    expect(assessPattern(signature, invalidSource, 100, scope)).toMatchObject({
      decision: "UNPROVEN", wins: 0, losses: 0, resolved: 0,
    });
  });

  it("keeps symbol, matrix and mode histories isolated in storage", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => { store.set(key, value); },
      },
    });
    savePatternOutcomes(scope, outcomes(3, 0));
    expect(loadPatternOutcomes({ ...scope, symbol: "ETHUSDT" })).toEqual([]);
    expect(loadPatternOutcomes({ ...scope, matrix: "B" })).toEqual([]);
    expect(loadPatternOutcomes({ ...scope, mode: "frequency" })).toEqual([]);
  });

  it("approves only >=3 wins at >=3:1", () => {
    expect(assessPattern(signature, outcomes(3, 0), 100, scope).decision).toBe("APPROVED");
    expect(assessPattern(signature, outcomes(3, 1), 100, scope).decision).toBe("APPROVED");
    expect(assessPattern(signature, outcomes(4, 1), 100, scope).decision).toBe("APPROVED");
    expect(assessPattern(signature, outcomes(2, 0), 100, scope).decision).toBe("UNPROVEN");
    expect(assessPattern(signature, outcomes(3, 2), 100, scope).decision).toBe("UNPROVEN");
  });
  it("blocks >=3 losses at >=3:1", () => {
    expect(assessPattern(signature, outcomes(0, 3), 100, scope).decision).toBe("BLOCKED");
    expect(assessPattern(signature, outcomes(1, 3), 100, scope).decision).toBe("BLOCKED");
    expect(assessPattern(signature, outcomes(1, 4), 100, scope).decision).toBe("BLOCKED");
  });
  it("excludes same-time and future outcomes", () => {
    const history = outcomes(3, 0);
    expect(assessPattern(signature, history, 3, scope).decision).toBe("UNPROVEN");
    expect(assessPattern(signature, history, 4, scope).decision).toBe("APPROVED");
  });
  it("uses only backtest evidence while isolating symbol, matrix, and mode", () => {
    expect(assessPattern(signature, outcomes(3, 0), 100, scope).decision).toBe("APPROVED");
    expect(assessPattern(signature, outcomes(3, 0, { symbol: "ETHUSDT" }), 100, scope).decision).toBe("UNPROVEN");
    expect(assessPattern(signature, outcomes(3, 0, { matrix: "B" }), 100, scope).decision).toBe("UNPROVEN");
    expect(assessPattern(signature, outcomes(3, 0, { mode: "frequency" }), 100, scope).decision).toBe("UNPROVEN");
    expect(patternFingerprint({ ...signature, direction: "SHORT" })).not.toBe(patternFingerprint(signature));
    expect(patternFingerprint({ ...signature, ltfConfirmation: "SCOB" })).not.toBe(patternFingerprint(signature));
  });

  it("uses originating setup identity across overlapping replay windows", () => {
    const trade = (overrides: Partial<BacktestTrade>): BacktestTrade => ({
      ts: 120, resolvedTs: 150, setupId: "BTCUSDT|A|strict|SETUP_1_INDUCED_OB|LONG|100|105|95",
      setupCreatedTs: 100, direction: "LONG", entry: 100, sl: 95, tp1: 110, tp: 115,
      exit: 115, outcome: "WIN", exitReason: "TP2", tp1Touched: true, hitTP1: false,
      timedOut: false, unfilledRunner: false, r: 3, reward: 15, rewardR: 3,
      breakevenMoved: false, confluenceScore: 35, confluenceModules: [],
      setupModel: "SETUP_1_INDUCED_OB", poiType: "DECISIONAL", htfPdQualified: true,
      entryFibPercent: 25, entryPdZone: "DISCOUNT", entryPdQualified: true,
      htfProtectedLevel: 90, htfExternalBoundary: 130, htfEquilibrium: 110,
      htfPdResult: "WIN", poiHigh: 102, poiLow: 98, ltfConfirmation: "CHOCH",
      closestMissPrice: null, closestMissDistance: null, closestMissTs: null,
      ...overrides,
    });
    const firstReplay = buildPatternOutcomes([trade({ ts: 120, resolvedTs: 150 })], scope);
    const overlappingReplay = buildPatternOutcomes([trade({ ts: 125, resolvedTs: 155 })], scope);
    expect(firstReplay[0].id).toBe(overlappingReplay[0].id);
    expect(firstReplay[0].ts).toBe(150);
    expect(assessPattern(signature, [...firstReplay, ...overlappingReplay], 200, scope)).toMatchObject({
      decision: "UNPROVEN", wins: 1, losses: 0, resolved: 1,
    });
  });

  it("deduplicates repeated backtest outcomes by stable ID", () => {
    const evidence = outcomes(2, 0);
    const third: PatternOutcome = { ...scope, id: "backtest-3", ts: 3, signature, outcome: "WIN" };
    expect(assessPattern(signature, [...evidence, third, third], 100, scope)).toMatchObject({
      decision: "APPROVED", wins: 3, losses: 0, resolved: 3,
    });
  });

  it("trains only from resolved WIN and LOSS trades", () => {
    const trade = (overrides: Partial<BacktestTrade>): BacktestTrade => ({
      ts: 10, resolvedTs: 20, direction: "LONG", entry: 100, sl: 95, tp1: 110, tp: 115,
      exit: 115, outcome: "WIN", exitReason: "TP2", tp1Touched: true, hitTP1: false,
      timedOut: false, unfilledRunner: false, r: 3, reward: 15, rewardR: 3,
      breakevenMoved: false, confluenceScore: 35, confluenceModules: [],
      setupModel: "SETUP_1_INDUCED_OB", poiType: "DECISIONAL", htfPdQualified: true,
      entryFibPercent: 25, entryPdZone: "DISCOUNT", entryPdQualified: true,
      htfProtectedLevel: 90, htfExternalBoundary: 130, htfEquilibrium: 110,
      htfPdResult: "WIN", poiHigh: 102, poiLow: 98, ltfConfirmation: "CHOCH",
      closestMissPrice: null, closestMissDistance: null, closestMissTs: null,
      ...overrides,
    });
    const evidence = buildPatternOutcomes([
      trade({ outcome: "WIN", resolvedTs: 20 }),
      trade({ outcome: "WIN", resolvedTs: undefined }),
      trade({ outcome: "BREAKEVEN", resolvedTs: 21 }),
      // A BE stop can carry positive excursion-based R, but it is not a resolved win/loss.
      trade({ outcome: "WIN", exitReason: "BE", resolvedTs: 21.5 }),
      trade({ outcome: "LOSS", resolvedTs: 22 }),
    ], scope);
    expect(evidence.map((item) => item.outcome)).toEqual(["WIN", "LOSS"]);
    expect(evidence.map((item) => item.ts)).toEqual([20, 22]);
  });

  it("authorizes a later setup only after three matching trades have resolved", () => {
    const trade = (ts: number, resolvedTs: number): BacktestTrade => ({
      ts, resolvedTs, direction: "LONG", entry: 100, sl: 95, tp1: 110, tp: 115,
      exit: 115, outcome: "WIN", exitReason: "TP2", tp1Touched: true, hitTP1: false,
      timedOut: false, unfilledRunner: false, r: 3, reward: 15, rewardR: 3,
      breakevenMoved: false, confluenceScore: 35, confluenceModules: [],
      setupModel: "SETUP_1_INDUCED_OB", poiType: "DECISIONAL", htfPdQualified: true,
      entryFibPercent: 25, entryPdZone: "DISCOUNT", entryPdQualified: true,
      htfProtectedLevel: 90, htfExternalBoundary: 130, htfEquilibrium: 110,
      htfPdResult: "WIN", poiHigh: 102, poiLow: 98, ltfConfirmation: "CHOCH",
      closestMissPrice: null, closestMissDistance: null, closestMissTs: null,
    });

    // Setups created at 10/20/30 resolve at 15/25/35.
    // At time 34 only two outcomes exist; at 36 all three are causal history.
    const evidence = buildPatternOutcomes([
      trade(10, 15), trade(20, 25), trade(30, 35),
    ], scope);

    expect(assessPattern(signature, evidence, 34, scope)).toMatchObject({
      decision: "UNPROVEN", wins: 2, losses: 0, resolved: 2,
    });
    expect(assessPattern(signature, evidence, 36, scope)).toMatchObject({
      decision: "APPROVED", wins: 3, losses: 0, resolved: 3,
    });
  });


  it("requires an exact match across all six backtest signature dimensions", () => {
    const mismatches: Array<[string, PatternSignature]> = [
      ["direction", { ...signature, direction: "SHORT" }],
      ["setup model", { ...signature, setupModel: "SETUP_2_LIQUIDITY_RAID" }],
      ["POI type", { ...signature, poiType: "EXTREME" }],
      ["LTF confirmation", { ...signature, ltfConfirmation: "BOTH" }],
      ["entry PD zone", { ...signature, entryPdZone: "PREMIUM" }],
      ["HTF PD qualification", { ...signature, htfPdQualified: false }],
    ];

    for (const [dimension, differentSignature] of mismatches) {
      expect(
        assessPattern(signature, outcomes(3, 0).map((outcome) => ({
          ...outcome,
          signature: differentSignature,
        })), 100, scope).decision,
        dimension,
      ).toBe("UNPROVEN");
      expect(patternFingerprint(differentSignature), dimension).not.toBe(patternFingerprint(signature));
    }
  });

});
