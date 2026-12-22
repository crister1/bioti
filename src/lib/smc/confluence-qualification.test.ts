import { describe, expect, it } from "vitest";
import { scoreConfluence } from "./confluence";

describe("Core SMC production qualification", () => {
  it("triggers on a valid 35-point Core SMC pass with no supplemental points", () => {
    const result = scoreConfluence({
      coreSMCValid: true,
      sdVolumeBacked: false,
      crtVelocity: false,
      breakoutRetest: false,
      horizontalSR: false,
    });
    expect(result.total).toBe(35);
    expect(result.triggered).toBe(true);
    expect(result.threshold).toBe(35);
  });

  it("does not trigger when Core SMC fails even if supplemental points exceed 35", () => {
    const result = scoreConfluence({
      coreSMCValid: false,
      sdVolumeBacked: true,
      crtVelocity: true,
      breakoutRetest: true,
      horizontalSR: true,
    });
    expect(result.total).toBe(65);
    expect(result.triggered).toBe(false);
  });

  it("keeps supplemental points in the diagnostic total without making them qualification gates", () => {
    const result = scoreConfluence({
      coreSMCValid: true,
      sdVolumeBacked: true,
      crtVelocity: false,
      breakoutRetest: false,
      horizontalSR: false,
    });
    expect(result.total).toBe(55);
    expect(result.triggered).toBe(true);
  });
});
