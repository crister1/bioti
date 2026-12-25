import { describe, expect, it } from "vitest";
import { isPremiumDiscountAligned } from "./pipeline";
import { fibLevel, fibZone } from "./fib";

describe("live-market and executable-entry premium/discount gate", () => {
  it("allows a LONG only when its executable entry is valid and live price is in discount", () => {
    expect(isPremiumDiscountAligned("LONG", true, "DISCOUNT")).toBe(true);
  });

  it("blocks a LONG when live price has moved into premium even if the limit entry is in discount", () => {
    expect(isPremiumDiscountAligned("LONG", true, "PREMIUM")).toBe(false);
  });

  it("allows a SHORT only when its executable entry is valid and live price is in premium", () => {
    expect(isPremiumDiscountAligned("SHORT", true, "PREMIUM")).toBe(true);
  });

  it("blocks a SHORT when live price is in discount even if the limit entry is in premium", () => {
    expect(isPremiumDiscountAligned("SHORT", true, "DISCOUNT")).toBe(false);
  });

  it("blocks either direction when the executable entry is on the wrong side of equilibrium", () => {
    expect(isPremiumDiscountAligned("LONG", false, "DISCOUNT")).toBe(false);
    expect(isPremiumDiscountAligned("SHORT", false, "PREMIUM")).toBe(false);
  });
});

describe("institutional displayed fib orientation", () => {
  it("measures percentage upward from external range low", () => {
    const high = 50_000;
    const low = 40_000;
    expect(fibLevel(44_100, high, low)).toBeCloseTo(0.41);
    expect(fibZone(fibLevel(44_100, high, low))).toBe("DISCOUNT");
    expect(fibLevel(45_900, high, low)).toBeCloseTo(0.59);
    expect(fibZone(fibLevel(45_900, high, low))).toBe("PREMIUM");
  });
});
