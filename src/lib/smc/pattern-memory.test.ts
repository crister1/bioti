import { assessPattern, patternFingerprint, type PatternOutcome, type PatternScope, type PatternSignature } from "./pattern-memory";

const signature: PatternSignature = {
  direction: "LONG",
  setupModel: "SETUP_1_INDUCED_OB",
  poiType: "DECISIONAL",
  ltfConfirmation: "CHOCH",
  entryPdZone: "DISCOUNT",
  htfPdQualified: true,
};
const scope: PatternScope = { symbol: "BTCUSDT", matrix: "A", mode: "strict", source: "BACKTEST" };
const outcomes = (wins: number, losses: number, source: "BACKTEST" | "LIVE" = "BACKTEST"): PatternOutcome[] =>
  Array.from({ length: wins + losses }, (_, i) => ({
    id: String(i), ts: i + 1, signature, outcome: i < wins ? "WIN" : "LOSS", source,
  }));

describe("Pattern Memory authorization", () => {
  it("approves only patterns with at least three wins and a 3:1 win-loss ratio", () => {
    expect(assessPattern(signature, outcomes(3, 0), 100, scope).decision).toBe("APPROVED");
    expect(assessPattern(signature, outcomes(3, 1), 100, scope).decision).toBe("APPROVED");
    expect(assessPattern(signature, outcomes(4, 1), 100, scope).decision).toBe("APPROVED");
    expect(assessPattern(signature, outcomes(2, 0), 100, scope).decision).toBe("UNPROVEN");
    expect(assessPattern(signature, outcomes(3, 2), 100, scope).decision).toBe("UNPROVEN");
  });

  it("blocks patterns with at least three losses and a 3:1 loss-win ratio", () => {
    expect(assessPattern(signature, outcomes(0, 3), 100, scope).decision).toBe("BLOCKED");
    expect(assessPattern(signature, outcomes(1, 3), 100, scope).decision).toBe("BLOCKED");
    expect(assessPattern(signature, outcomes(1, 4), 100, scope).decision).toBe("BLOCKED");
  });

  it("excludes same-time and future outcomes to prevent look-ahead", () => {
    const history = outcomes(3, 0);
    expect(assessPattern(signature, history, 3, scope).decision).toBe("UNPROVEN");
    expect(assessPattern(signature, history, 4, scope).decision).toBe("APPROVED");
  });

  it("keeps live and backtest evidence separate and fingerprints structural fields", () => {
    expect(assessPattern(signature, outcomes(3, 0, "LIVE"), 100, scope).decision).toBe("UNPROVEN");
    expect(patternFingerprint({ ...signature, direction: "SHORT" })).not.toBe(patternFingerprint(signature));
    expect(patternFingerprint({ ...signature, ltfConfirmation: "SCOB" })).not.toBe(patternFingerprint(signature));
  });
});
