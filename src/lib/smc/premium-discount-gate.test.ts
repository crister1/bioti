import { describe, expect, it } from "vitest";
import { fibLevel, fibZone } from "./fib";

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
