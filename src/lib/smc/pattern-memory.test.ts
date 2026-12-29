import { describe, expect, it } from "vitest";
import { assessPattern, buildPatternOutcomes, patternFingerprint, type PatternOutcome, type PatternScope, type PatternSignature } from "./pattern-memory";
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
  it("isolates symbol, matrix, mode, and source evidence", () => {
    expect(assessPattern(signature, outcomes(3, 0, { source: "LIVE" }), 100, scope).decision).toBe("UNPROVEN");
    expect(assessPattern(signature, outcomes(3, 0, { symbol: "ETHUSDT" }), 100, scope).decision).toBe("UNPROVEN");
    expect(assessPattern(signature, outcomes(3, 0, { matrix: "B" }), 100, scope).decision).toBe("UNPROVEN");
    expect(assessPattern(signature, outcomes(3, 0, { mode: "frequency" }), 100, scope).decision).toBe("UNPROVEN");
    expect(patternFingerprint({ ...signature, direction: "SHORT" })).not.toBe(patternFingerprint(signature));
    expect(patternFingerprint({ ...signature, ltfConfirmation: "SCOB" })).not.toBe(patternFingerprint(signature));
  });
});
