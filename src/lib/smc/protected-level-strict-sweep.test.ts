import { describe, expect, it } from "vitest";
import { sweepsLiquidityPool } from "./institutional-structure";

describe("strict liquidity-pool sweep threshold", () => {
  it("requires a LOW wick to extend beyond the pool by the full tolerance", () => {
    expect(sweepsLiquidityPool("LOW", 99.9, 100, 0.1)).toBe(true);
    expect(sweepsLiquidityPool("LOW", 99.91, 100, 0.1)).toBe(false);
    expect(sweepsLiquidityPool("LOW", 100, 100, 0.1)).toBe(false);
    expect(sweepsLiquidityPool("LOW", 100.01, 100, 0.1)).toBe(false);
  });

  it("requires a HIGH wick to extend beyond the pool by the full tolerance", () => {
    expect(sweepsLiquidityPool("HIGH", 100.1, 100, 0.1)).toBe(true);
    expect(sweepsLiquidityPool("HIGH", 100.09, 100, 0.1)).toBe(false);
    expect(sweepsLiquidityPool("HIGH", 100, 100, 0.1)).toBe(false);
    expect(sweepsLiquidityPool("HIGH", 99.99, 100, 0.1)).toBe(false);
  });

  it("rejects non-finite values and negative tolerance", () => {
    expect(sweepsLiquidityPool("LOW", Number.NaN, 100, 0.1)).toBe(false);
    expect(sweepsLiquidityPool("HIGH", 101, 100, Number.POSITIVE_INFINITY)).toBe(false);
    expect(sweepsLiquidityPool("LOW", 99, 100, -0.1)).toBe(false);
  });
});
