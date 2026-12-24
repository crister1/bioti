import { describe, expect, it } from "vitest";
import { createConfluenceDiagnostics, isCoreSMCShadowCandidate, recordConfluenceEvaluation } from "./backtest-confluence-diagnostics";

describe("backtest confluence diagnostics", () => {
  it("aggregates score buckets, module pass rates and checklist failures", () => {
    const d = createConfluenceDiagnostics();
    recordConfluenceEvaluation(d, 65, [
      { key: "CORE_SMC", label: "Core SMC", points: 35, max: 35, passed: true },
      { key: "CRT", label: "CRT", points: 0, max: 15, passed: false },
    ], [{ key: "choch", label: "CHoCH", passed: false, detail: "No valid CHoCH" }], 70, ["No confirmed internal inducement swing beyond the Order Block.", "No confirmed lower-timeframe CHoCH or engulfing confirmation after the tap."]);
    recordConfluenceEvaluation(d, 75, [
      { key: "CORE_SMC", label: "Core SMC", points: 35, max: 35, passed: true },
      { key: "CRT", label: "CRT", points: 15, max: 15, passed: true },
    ], [{ key: "choch", label: "CHoCH", passed: true }]);
    expect(d.evaluations).toBe(2);
    expect(d.scoreSum / d.evaluations).toBe(70);
    expect(d.scoreMax).toBe(75);
    expect(d.scoreBuckets["60-69"]).toBe(1);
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
  it("selects below-70 Core SMC passes only", () => {
    expect(isCoreSMCShadowCandidate(65, modules)).toBe(true);
    expect(isCoreSMCShadowCandidate(70, modules)).toBe(false);
    expect(isCoreSMCShadowCandidate(65, modules.map((m) => ({ ...m, passed: false })))).toBe(false);
    expect(isCoreSMCShadowCandidate(Number.NaN, modules)).toBe(false);
  });
});
