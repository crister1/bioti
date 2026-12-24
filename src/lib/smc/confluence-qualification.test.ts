import "./institutional-engine-v2.test";
import { describe, expect, it } from "vitest";
import { scoreConfluence } from "./confluence";

describe("Core SMC authorization and independent confluence checks", () => {
  it("authorizes only when the mandatory Core SMC engine passes", () => {
    const result = scoreConfluence({
      coreSMCValid: true,
      sdVolumeBacked: false,
      crtVelocity: false,
      breakoutRetest: false,
      horizontalSR: false,
    });
    expect(result.total).toBe(60);
    expect(result.triggered).toBe(true);
    expect(result.modules.filter((module) => module.key !== "CORE_SMC" && module.passed)).toHaveLength(0);
  });

  it("never authorizes when Core SMC fails, regardless of confluence score", () => {
    const result = scoreConfluence({
      coreSMCValid: false,
      sdVolumeBacked: true,
      crtVelocity: true,
      breakoutRetest: true,
      horizontalSR: true,
    });
    expect(result.total).toBe(40);
    expect(result.triggered).toBe(false);
  });

  it("keeps all four confluence checks independent of Core SMC authorization", () => {
    const result = scoreConfluence({
      coreSMCValid: true,
      sdVolumeBacked: true,
      crtVelocity: false,
      breakoutRetest: true,
      horizontalSR: false,
    });
    expect(result.modules.map((module) => [module.key, module.passed])).toEqual([
      ["CORE_SMC", true],
      ["SUPPLY_DEMAND", true],
      ["CRT", false],
      ["BREAKOUT_RETEST", true],
      ["HORIZONTAL_SR", false],
    ]);
    expect(result.triggered).toBe(true);
  });

  it("does not allow supplemental checks to override a failed Core SMC gate", () => {
    const result = scoreConfluence({
      coreSMCValid: false,
      sdVolumeBacked: true,
      crtVelocity: true,
      breakoutRetest: true,
      horizontalSR: true,
    });
    expect(result.modules.filter((module) => module.passed)).toHaveLength(4);
    expect(result.triggered).toBe(false);
  });
});
