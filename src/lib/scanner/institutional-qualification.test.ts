import { describe, expect, it } from "vitest";
import {
  INSTITUTIONAL_MIN_VALIDATION_TRADES,
  qualifiesForInstitutionalScan,
  wilsonWinRateLowerBound,
} from "./institutional-qualification";

const sample = (total: number, wins: number, options: { openRunners?: number; badChronology?: boolean } = {}) => {
  const closed = total - (options.openRunners ?? 0);
  return Array.from({ length: total }, (_, index) => {
    const runnerOpen = index >= closed;
    const win = index < wins;
    return {
      r: runnerOpen ? 0.1 : win ? 0.25 : -1,
      runnerOpen,
      signalTs: index + 1,
      resolvedTs: options.badChronology && index === 0 ? index + 1 : index + 2,
    };
  });
};

describe("institutional scanner qualification", () => {
  it("requires a statistically supported 90% lower confidence bound", () => {
    expect(INSTITUTIONAL_MIN_VALIDATION_TRADES).toBe(35);
    expect(wilsonWinRateLowerBound(35, 35)).toBeGreaterThanOrEqual(0.9);
    expect(wilsonWinRateLowerBound(34, 34)).toBeLessThan(0.9);
    expect(wilsonWinRateLowerBound(96, 100)).toBeGreaterThanOrEqual(0.9);
    expect(wilsonWinRateLowerBound(95, 100)).toBeLessThan(0.9);
  });

  it("rejects small samples even when their observed win rate is 100%", () => {
    expect(qualifiesForInstitutionalScan(sample(34, 34))).toBe(false);
  });

  it("accepts only a sufficiently large, high-confidence, profitable sample", () => {
    expect(qualifiesForInstitutionalScan(sample(35, 35))).toBe(true);
    expect(qualifiesForInstitutionalScan(sample(100, 96))).toBe(true);
  });

  it("excludes partially banked trades whose runners remain open", () => {
    expect(qualifiesForInstitutionalScan(sample(40, 35, { openRunners: 5 }))).toBe(true);
    expect(qualifiesForInstitutionalScan(sample(40, 34, { openRunners: 5 }))).toBe(false);
  });

  it("rejects invalid chronology and samples without positive net expectancy", () => {
    expect(qualifiesForInstitutionalScan(sample(35, 35, { badChronology: true }))).toBe(false);
    const losing = sample(35, 35).map((trade) => ({ ...trade, r: -0.1 }));
    expect(qualifiesForInstitutionalScan(losing)).toBe(false);
  });
});
