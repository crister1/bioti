import { describe, expect, it } from "vitest";
import { createConfluenceDiagnostics, isCoreSMCShadowCandidate, recordConfluenceEvaluation } from "./backtest-confluence-diagnostics";

describe("backtest confluence diagnostics", () => {
  it("aggregates score buckets, module pass rates and checklist failures", () => {
    const d = createConfluenceDiagnostics();
    recordConfluenceEvaluation(d, 55, [
      { key: "CORE_SMC", label: "Core SMC", points: 60, max: 60, passed: true },
      { key: "CRT", label: "CRT", points: 0, max: 10, passed: false },
    ], [{ key: "choch", label: "CHoCH", passed: false, detail: "No valid CHoCH" }], 60, ["No confirmed internal inducement swing beyond the Order Block.", "No confirmed lower-timeframe CHoCH or engulfing confirmation after the tap."]);
    recordConfluenceEvaluation(d, 75, [
      { key: "CORE_SMC", label: "Core SMC", points: 35, max: 35, passed: true },
      { key: "CRT", label: "CRT", points: 10, max: 10, passed: true },
    ], [{ key: "choch", label: "CHoCH", passed: true }]);
    expect(d.evaluations).toBe(2);
    expect(d.scoreSum / d.evaluations).toBe(65);
    expect(d.scoreMax).toBe(75);
    expect(d.scoreBuckets["50-59"]).toBe(1);
    expect(d.scoreBuckets["70-79"]).toBe(1);
    expect(d.modules.CORE_SMC.passed).toBe(2);
    expect(d.modules.CRT.failed).toBe(1);
    expect(d.checklistFailures.choch.failed).toBe(1);
    expect(d.checklistFailureDetails["choch::No valid CHoCH"].failed).toBe(1);
    expect(d.coreBlockReasons["No confirmed internal inducement swing beyond the Order Block."].failed).toBe(1);
    expect(d.coreBlockReasons["No confirmed lower-timeframe CHoCH or engulfing confirmation after the tap."].failed).toBe(1);
    expect(d.coreSMCPassed).toBe(2);
    expect(d.coreSMCPassedBelowThreshold).toBe(1);
    expect(d.coreSMCPassedNoSupplementalModules).toBe(1);
  });
  it("counts checklist failures independently without changing qualification", () => {
    const d = createConfluenceDiagnostics();
    recordConfluenceEvaluation(d, 35, [
      { key: "CORE_SMC", label: "Core SMC", points: 0, max: 35, passed: false },
    ], [
      { key: "bias", label: "HTF bias", passed: false },
      { key: "poi", label: "Protected POI", passed: false },
    ]);
    expect(d.checklistFailures.bias.failed).toBe(1);
    expect(d.checklistFailures.poi.failed).toBe(1);
    expect(d.coreSMCPassed).toBe(0);
  });
});

describe("Core SMC shadow candidate selection", () => {
  const modules = [
    { key: "CORE_SMC", label: "Core SMC", points: 35, max: 35, passed: true },
    { key: "CRT", label: "CRT", points: 0, max: 15, passed: false },
  ];
  it("selects below-threshold Core SMC passes only", () => {
    expect(isCoreSMCShadowCandidate(55, modules)).toBe(true);
    expect(isCoreSMCShadowCandidate(60, modules)).toBe(false);
    expect(isCoreSMCShadowCandidate(55, modules.map((m) => ({ ...m, passed: false })))).toBe(false);
    expect(isCoreSMCShadowCandidate(Number.NaN, modules)).toBe(false);
  });
});
