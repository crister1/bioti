import { describe, expect, it } from "vitest";
import { scoreConfluence } from "./confluence";

describe("Bióti strategy qualification", () => {
  it("does not trigger on Core SMC alone", () => {
    const result = scoreConfluence({
      coreSMCValid: true,
      sdVolumeBacked: false,
      crtVelocity: false,
      breakoutRetest: false,
      horizontalSR: false,
    });
    expect(result.total).toBe(35);
    expect(result.triggered).toBe(false);
    expect(result.threshold).toBe(70);
  });

  it("never triggers when Core SMC fails, regardless of supplemental score", () => {
    const result = scoreConfluence({
      coreSMCValid: false,
      sdVolumeBacked: true,
      crtVelocity: true,
      breakoutRetest: true,
      horizontalSR: true,
    });
    expect(result.total).toBe(100);
    expect(result.triggered).toBe(false);
  });

  it("requires at least two corroborators, including price/structure evidence", () => {
    const volumeOnly = scoreConfluence({
      coreSMCValid: true,
      sdVolumeBacked: true,
      crtVelocity: true,
      breakoutRetest: false,
      horizontalSR: false,
    });
    expect(volumeOnly.total).toBe(70);
    expect(volumeOnly.triggered).toBe(false);

    const oneStructural = scoreConfluence({
      coreSMCValid: true,
      sdVolumeBacked: true,
      crtVelocity: false,
      breakoutRetest: true,
      horizontalSR: false,
    });
    expect(oneStructural.total).toBe(70);
    expect(oneStructural.triggered).toBe(true);
  });

  it("requires the full 70-point threshold even when structural confirmation exists", () => {
    const result = scoreConfluence({
      coreSMCValid: true,
      sdVolumeBacked: false,
      crtVelocity: true,
      breakoutRetest: true,
      horizontalSR: false,
    });
    expect(result.total).toBe(65);
    expect(result.triggered).toBe(false);
  });

  it("qualifies two price/structure corroborators when their combined evidence reaches 70", () => {
    const result = scoreConfluence({
      coreSMCValid: true,
      sdVolumeBacked: false,
      crtVelocity: false,
      breakoutRetest: true,
      horizontalSR: true,
    });
    expect(result.total).toBe(65);
    expect(result.triggered).toBe(false);
  });

  it("qualifies mixed corroboration when the score and structure gates pass", () => {
    const result = scoreConfluence({
      coreSMCValid: true,
      sdVolumeBacked: true,
      crtVelocity: false,
      breakoutRetest: true,
      horizontalSR: false,
    });
    expect(result.total).toBe(70);
    expect(result.triggered).toBe(true);
  });
});
