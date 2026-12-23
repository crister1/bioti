import { describe, expect, it } from "vitest";
import { isPremiumDiscountAligned } from "./pipeline";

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
