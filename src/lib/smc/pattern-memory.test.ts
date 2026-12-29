import { afterEach, describe, expect, it, vi } from "vitest";
import { assessPattern, buildPatternOutcomes, loadPatternOutcomes, patternFingerprint, patternMemoryStorageKey, savePatternOutcomes, type PatternOutcome, type PatternScope, type PatternSignature } from "./pattern-memory";
import type { BacktestTrade } from "./backtest";
const signature: PatternSignature = { direction: "LONG", setupModel: "SETUP_1_INDUCED_OB", poiType: "DECISIONAL", ltfConfirmation: "CHOCH", entryPdZone: "DISCOUNT", htfPdQualified: true };
const scope: PatternScope = { symbol: "BTCUSDT", matrix: "A", mode: "strict", source: "BACKTEST" };
const outcomes = (wins: number, losses: number, overrides: Partial<PatternScope> = {}): PatternOutcome[] =>
  Array.from({ length: wins + losses }, (_, i) => ({ ...scope, ...overrides, id: String(i), ts: i + 1, signature, outcome: i < wins ? "WIN" : "LOSS" }));
describe("Pattern Memory authorization", () => {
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
  it("counts an overlapping setup ID only once", () => {
    const repeated = { ...outcomes(1, 0)[0], id: "same-setup" };
    expect(assessPattern(signature, [repeated, repeated, repeated], 100, scope).decision).toBe("UNPROVEN");
  });
  it("isolates symbol, matrix, mode, and source evidence", () => {
    expect(assessPattern(signature, outcomes(3, 0, { symbol: "ETHUSDT" }), 100, scope).decision).toBe("UNPROVEN");
    expect(assessPattern(signature, outcomes(3, 0, { matrix: "B" }), 100, scope).decision).toBe("UNPROVEN");
    expect(assessPattern(signature, outcomes(3, 0, { mode: "frequency" }), 100, scope).decision).toBe("UNPROVEN");
    expect(patternFingerprint({ ...signature, direction: "SHORT" })).not.toBe(patternFingerprint(signature));
    expect(patternFingerprint({ ...signature, ltfConfirmation: "SCOB" })).not.toBe(patternFingerprint(signature));
  });
  it("builds chronological BACKTEST evidence only from resolved WIN/LOSS trades", () => {
    const trade = (overrides: Partial<BacktestTrade>) => ({
      ts: 10, resolvedTs: 20, direction: "LONG", entry: 100, sl: 90, tp1: 110, tp: 120,
      exit: 120, outcome: "WIN", exitReason: "TP2", tp1Touched: true, hitTP1: false,
      timedOut: false, unfilledRunner: false, r: 2, reward: 120, rewardR: 2,
      breakevenMoved: false, confluenceScore: 35, confluenceModules: [],
      setupModel: "SETUP_1_INDUCED_OB", poiType: "DECISIONAL", htfPdQualified: true,
      entryFibPercent: 25, entryPdZone: "DISCOUNT", entryPdQualified: true,
      htfProtectedLevel: 90, htfExternalBoundary: 130, htfEquilibrium: 110,
      htfPdResult: "WIN", poiTs: 7, poiHigh: 105, poiLow: 95, ltfConfirmation: "CHOCH",
      closestMissPrice: null, closestMissDistance: null, closestMissTs: null,
      ...overrides,
    } as unknown as BacktestTrade);
    const evidence = buildPatternOutcomes([
      trade({ ts: 30, resolvedTs: 50, outcome: "LOSS", exitReason: "SL", r: -1 }),
      trade({ ts: 5, resolvedTs: 15, outcome: "WIN" }),
      trade({ ts: 40, resolvedTs: undefined }),
      trade({ ts: 45, resolvedTs: 60, outcome: "BREAKEVEN" }),
      trade({ ts: 70, resolvedTs: 65 }),
      trade({ ts: Number.NaN, resolvedTs: 80 }),
    ], scope);
    expect(evidence.map((item) => [item.ts, item.outcome])).toEqual([[15, "WIN"], [50, "LOSS"]]);
    expect(evidence.every((item) => item.source === "BACKTEST" && item.symbol === "BTCUSDT")).toBe(true);
    expect(evidence[0].signature).toEqual(signature);
    // Different fill timestamps and entries from the same originating POI
    // must resolve to one evidence identity across overlapping replay windows.
    expect(evidence[0].id).toBe(evidence[1].id);
    expect(evidence[0].id.startsWith("POI_V2:")).toBe(true);
    const distinctBoundary = buildPatternOutcomes([
      trade({ ts: 12, resolvedTs: 22, poiLow: 94 }),
    ], scope);
    expect(distinctBoundary[0].id).not.toBe(evidence[0].id);
    const legacy = buildPatternOutcomes([
      trade({ ts: 13, resolvedTs: 23, poiTs: undefined }),
    ], scope);
    expect(legacy[0].id.startsWith("POI_V2:")).toBe(false);
    const distinctPoi = buildPatternOutcomes([
      trade({ ts: 11, resolvedTs: 21, poiTs: 8 }),
    ], scope);
    expect(distinctPoi[0].id).not.toBe(evidence[0].id);
  });
});


describe("Pattern Memory persistence", () => {
  const storage = new Map<string, string>();
  const localStorageMock = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
    clear: () => storage.clear(),
    key: (index: number) => [...storage.keys()][index] ?? null,
    get length() { return storage.size; },
  };

  afterEach(() => {
    storage.clear();
    vi.unstubAllGlobals();
  });

  it("uses a dedicated Pattern Memory ledger and never reads legacy v1 evidence", () => {
    vi.stubGlobal("window", { localStorage: localStorageMock });
    const v2Key = patternMemoryStorageKey(scope);
    const v1Key = v2Key.replace("bioti.pattern-memory.ledger.v1", "bioti.pattern-memory");
    storage.set(v1Key, JSON.stringify(outcomes(3, 0)));
    expect(v2Key).toContain("bioti.pattern-memory.ledger.v1:");
    expect(loadPatternOutcomes(scope)).toEqual([]);
  });

  it("migrates safe POI_V2 evidence into the new independent ledger", () => {
    vi.stubGlobal("window", { localStorage: localStorageMock });
    const legacyKey = patternMemoryStorageKey(scope).replace("bioti.pattern-memory.ledger.v1", "bioti.pattern-memory.v2");
    const legacyEvidence = outcomes(3, 0).map((o, i) => ({ ...o, id: `POI_V2:${i}` }));
    storage.set(legacyKey, JSON.stringify(legacyEvidence));
    expect(loadPatternOutcomes(scope)).toHaveLength(3);
    const raw = storage.get(patternMemoryStorageKey(scope));
    expect(raw).toBeTruthy();
    const ledger = JSON.parse(raw!) as { schemaVersion: number; outcomes: PatternOutcome[] };
    expect(ledger.schemaVersion).toBe(1);
    expect(ledger.outcomes).toHaveLength(3);
    // The previous store remains intact as a recovery source; it is no longer the active ledger.
    expect(storage.has(legacyKey)).toBe(true);
  });

  it("merges persisted evidence by stable ID without double-counting replay overlap", () => {
    vi.stubGlobal("window", { localStorage: localStorageMock });
    const first = outcomes(1, 0)[0];
    const duplicate = { ...first, ts: first.ts + 10, outcome: "LOSS" as const };
    savePatternOutcomes(scope, [first]);
    savePatternOutcomes(scope, [duplicate, duplicate]);
    const loaded = loadPatternOutcomes(scope);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].id).toBe(first.id);
    expect(loaded[0].outcome).toBe("LOSS");
    expect(loaded[0].ts).toBe(duplicate.ts);
  });

  it("does not allow evidence from another scope to enter the current scope", () => {
    vi.stubGlobal("window", { localStorage: localStorageMock });
    const otherScope = { ...scope, matrix: "B" };
    savePatternOutcomes(otherScope, outcomes(3, 0, { matrix: "B" }));
    expect(loadPatternOutcomes(scope)).toEqual([]);
    expect(loadPatternOutcomes(otherScope)).toHaveLength(3);
  });
});
