import { describe, expect, it } from "vitest";
import {
  INSTITUTIONAL_MIN_VALIDATION_TRADES,
  INSTITUTIONAL_TARGET_WIN_RATE,
  qualifiesForInstitutionalScan,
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
  it("uses the established 70% win-rate gate", () => {
    expect(INSTITUTIONAL_TARGET_WIN_RATE).toBe(70);
    expect(INSTITUTIONAL_MIN_VALIDATION_TRADES).toBe(35);
    expect(qualifiesForInstitutionalScan(sample(35, 25))).toBe(true);
    expect(qualifiesForInstitutionalScan(sample(35, 24))).toBe(false);
  });

  it("requires the minimum resolved sample even when observed win rate is 100%", () => {
    expect(qualifiesForInstitutionalScan(sample(34, 34))).toBe(false);
  });

  it("excludes partially banked trades whose runners remain open", () => {
    expect(qualifiesForInstitutionalScan(sample(40, 28, { openRunners: 5 }))).toBe(true);
    expect(qualifiesForInstitutionalScan(sample(40, 27, { openRunners: 5 }))).toBe(false);
  });

  it("rejects invalid chronology and samples without positive net expectancy", () => {
    expect(qualifiesForInstitutionalScan(sample(35, 35, { badChronology: true }))).toBe(false);
    const losing = sample(35, 35).map((trade) => ({ ...trade, r: -0.1 }));
    expect(qualifiesForInstitutionalScan(losing)).toBe(false);
  });
});
