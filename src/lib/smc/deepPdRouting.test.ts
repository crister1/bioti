import { describe, expect, it } from "vitest";
import { isDeepPdExtreme, resolveDeepPdSetupRouting } from "./pipeline";

describe("deep HTF premium/discount extreme routing", () => {
  it("routes LONG at 9.9% to Setup 2 only", () => {
    expect(isDeepPdExtreme("LONG", 109.9, 100, 200)).toBe(true);
    expect(resolveDeepPdSetupRouting(true, "AWAITING_LTF_CONFIRMATION")).toEqual({
      evaluateSetup1: false,
      evaluateSetup2: true,
      allowSetup1Authorization: false,
    });
  });

  it("does not activate the LONG route at exactly 10%", () => {
    expect(isDeepPdExtreme("LONG", 110, 100, 200)).toBe(false);
  });

  it("routes SHORT at 90.1% to Setup 2 only", () => {
    expect(isDeepPdExtreme("SHORT", 190.1, 100, 200)).toBe(true);
    expect(resolveDeepPdSetupRouting(true, "AWAITING_LTF_CONFIRMATION")).toEqual({
      evaluateSetup1: false,
      evaluateSetup2: true,
      allowSetup1Authorization: false,
    });
  });

  it("does not activate the SHORT route at exactly 90%", () => {
    expect(isDeepPdExtreme("SHORT", 190, 100, 200)).toBe(false);
  });

  it.each([
    ["missing protected level", 110, undefined, 200],
    ["missing external range", 110, 100, undefined],
    ["non-finite protected level", 110, Number.NaN, 200],
    ["non-finite external range", 190, 100, Number.POSITIVE_INFINITY],
    ["zero-width range", 100, 100, 100],
    ["non-finite current price", Number.NaN, 100, 200],
  ])("fails closed for %s", (_label, price, protectedLevel, externalRange) => {
    expect(isDeepPdExtreme("LONG", price, protectedLevel, externalRange)).toBe(false);
    expect(isDeepPdExtreme("SHORT", price, protectedLevel, externalRange)).toBe(false);
  });

  it("never evaluates or authorizes Setup 1 while deep-extreme routing is active", () => {
    for (const state of ["TRACKING", "AWAITING_LTF_CONFIRMATION", "AWAITING_LTF_CHOCH"] as const) {
      expect(resolveDeepPdSetupRouting(true, state)).toEqual({
        evaluateSetup1: false,
        evaluateSetup2: true,
        allowSetup1Authorization: false,
      });
    }
  });

  it("preserves normal Setup 1-first routing outside deep extremes", () => {
    expect(resolveDeepPdSetupRouting(false, "AWAITING_LTF_CONFIRMATION")).toEqual({
      evaluateSetup1: true,
      evaluateSetup2: false,
      allowSetup1Authorization: true,
    });
  });
});
