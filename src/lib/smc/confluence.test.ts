import { describe, expect, it } from "vitest";
import { scoreConfluence } from "./confluence";

describe("Core SMC independent 35/35 qualification gate", () => {
  it("does not let all supplemental modules compensate for a failed Core SMC checklist", () => {
    const result = scoreConfluence({
      coreSMCValid: false,
      sdVolumeBacked: true,
      crtVelocity: true,
      breakoutRetest: true,
      horizontalSR: true,
    });

    expect(result.total).toBe(65);
    expect(result.modules[0]).toMatchObject({ key: "CORE_SMC", points: 0, max: 35, passed: false });
    expect(result.triggered).toBe(false);
  });

  it("passes when Core SMC independently earns all 35 points, even without supplemental points", () => {
    const result = scoreConfluence({
      coreSMCValid: true,
      sdVolumeBacked: false,
      crtVelocity: false,
      breakoutRetest: false,
      horizontalSR: false,
    });

    expect(result.total).toBe(35);
    expect(result.modules[0]).toMatchObject({ key: "CORE_SMC", points: 35, max: 35, passed: true });
    expect(result.triggered).toBe(true);
  });

  it("keeps supplemental points in the aggregate without changing the Core SMC gate", () => {
    const result = scoreConfluence({
      coreSMCValid: true,
      sdVolumeBacked: true,
      crtVelocity: true,
      breakoutRetest: true,
      horizontalSR: true,
    });

    expect(result.total).toBe(100);
    expect(result.triggered).toBe(true);
  });
});
