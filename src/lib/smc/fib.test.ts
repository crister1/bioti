import { describe, expect, it } from "vitest";
import { fibLevel, fibZone, validFibEntry } from "./fib";

describe("canonical premium/discount fib orientation", () => {
  const high = 50_000;
  const low = 40_000;

  it("measures market position from the external range low toward the high", () => {
    expect(fibLevel(40_000, high, low)).toBe(0);
    expect(fibLevel(45_000, high, low)).toBe(0.5);
    expect(fibLevel(50_000, high, low)).toBe(1);
    expect(fibLevel(44_100, high, low)).toBeCloseTo(0.41);
    expect(fibLevel(45_900, high, low)).toBeCloseTo(0.59);
  });

  it("preserves prices outside the active range instead of clamping them to 0% or 100%", () => {
    expect(fibLevel(39_000, high, low)).toBeCloseTo(-0.1);
    expect(fibLevel(51_000, high, low)).toBeCloseTo(1.1);
    expect(fibZone(fibLevel(39_000, high, low))).toBe("DISCOUNT");
    expect(fibZone(fibLevel(51_000, high, low))).toBe("PREMIUM");
  });

  it("classifies values below 50% as discount and above 50% as premium", () => {
    expect(fibZone(fibLevel(44_100, high, low))).toBe("DISCOUNT");
    expect(fibZone(fibLevel(45_900, high, low))).toBe("PREMIUM");
    expect(fibZone(fibLevel(45_000, high, low))).toBe("EQUILIBRIUM");
  });

  it("keeps the directional entry gate aligned with the displayed percentage", () => {
    expect(validFibEntry(44_100, high, low, "LONG")).toBe(true);
    expect(validFibEntry(44_100, high, low, "SHORT")).toBe(false);
    expect(validFibEntry(45_900, high, low, "SHORT")).toBe(true);
    expect(validFibEntry(45_900, high, low, "LONG")).toBe(false);
  });
});
