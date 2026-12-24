import { describe, expect, it } from "vitest";
import { passesTimeframeAlignment } from "./timeframe-alignment";

const base = { direction: "LONG" as const, directionalMandate: true, htfBias: "LONG" as const, mtfBias: "SHORT" as const };

describe("optional MTF and HTF alignment", () => {
  it("does not require either timeframe to agree by default", () => {
    expect(passesTimeframeAlignment(base)).toBe(true);
  });
  it("can require MTF alignment independently", () => {
    expect(passesTimeframeAlignment({ ...base, requireMtfAlignment: true })).toBe(false);
    expect(passesTimeframeAlignment({ ...base, mtfBias: "LONG", requireMtfAlignment: true })).toBe(true);
  });
  it("can require HTF alignment independently", () => {
    expect(passesTimeframeAlignment({ ...base, htfBias: "SHORT", requireHtfAlignment: true })).toBe(false);
    expect(passesTimeframeAlignment({ ...base, requireHtfAlignment: true })).toBe(true);
  });
  it("can require both independently", () => {
    expect(passesTimeframeAlignment({ ...base, requireMtfAlignment: true, requireHtfAlignment: true })).toBe(false);
    expect(passesTimeframeAlignment({ ...base, mtfBias: "LONG", requireMtfAlignment: true, requireHtfAlignment: true })).toBe(true);
  });
  it("never invents a direction when both timeframe structures are neutral", () => {
    expect(passesTimeframeAlignment({ ...base, directionalMandate: false, htfBias: "RANGING", mtfBias: "RANGING" })).toBe(false);
  });
});
