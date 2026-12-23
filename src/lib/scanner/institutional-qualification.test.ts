import { describe, expect, it } from "vitest";
import {
  INSTITUTIONAL_MIN_VALIDATION_TRADES,
  qualifiesForInstitutionalScan,
  wilsonWinRateLowerBound,
} from "./institutional-qualification";

describe("institutional scanner qualification", () => {
  it("requires a statistically supported 90% lower confidence bound", () => {
    expect(INSTITUTIONAL_MIN_VALIDATION_TRADES).toBe(36);
    expect(wilsonWinRateLowerBound(36, 36)).toBeGreaterThanOrEqual(0.9);
    expect(wilsonWinRateLowerBound(35, 35)).toBeLessThan(0.9);
    expect(wilsonWinRateLowerBound(96, 100)).toBeGreaterThanOrEqual(0.9);
    expect(wilsonWinRateLowerBound(95, 100)).toBeLessThan(0.9);
  });

  it("rejects small samples even when their observed win rate is 100%", () => {
    expect(qualifiesForInstitutionalScan({
      totalTrades: 35,
      winningTrades: 35,
      winRate: 100,
      profitFactor: Infinity,
      avgR: 0.5,
    })).toBe(false);
  });

  it("accepts only a sufficiently large, high-confidence, profitable sample", () => {
    expect(qualifiesForInstitutionalScan({
      totalTrades: 36,
      winningTrades: 36,
      winRate: 100,
      profitFactor: Infinity,
      avgR: 0.25,
    })).toBe(true);
    expect(qualifiesForInstitutionalScan({
      totalTrades: 100,
      winningTrades: 96,
      winRate: 96,
      profitFactor: 1.4,
      avgR: 0.18,
    })).toBe(true);
  });

  it("rejects high win rates when net expectancy or profit factor is not positive", () => {
    const base = { totalTrades: 36, winningTrades: 36, winRate: 100, profitFactor: 1.5, avgR: 0.2 };
    expect(qualifiesForInstitutionalScan({ ...base, profitFactor: 0.9 })).toBe(false);
    expect(qualifiesForInstitutionalScan({ ...base, avgR: 0 })).toBe(false);
    expect(qualifiesForInstitutionalScan({ ...base, avgR: -0.1 })).toBe(false);
  });

  it("rejects inconsistent or invalid trade counts", () => {
    expect(qualifiesForInstitutionalScan({
      totalTrades: 36, winningTrades: 37, winRate: 100, profitFactor: 2, avgR: 0.2,
    })).toBe(false);
    expect(wilsonWinRateLowerBound(2, 1)).toBe(0);
  });
});
