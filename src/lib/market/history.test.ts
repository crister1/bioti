import { describe, expect, it } from "vitest";
import { HISTORY_DAYS, historyLimit, scanHistoryLimit } from "./history";

describe("30-day native history limits", () => {
  it("uses the full 30-day window for scanner and analysis across native timeframes", () => {
    expect(HISTORY_DAYS).toBe(30);
    for (const timeframe of ["M1", "M5", "M15", "M30", "1H", "4H", "1D"]) {
      expect(scanHistoryLimit(timeframe)).toBe(historyLimit(timeframe));
    }
    expect(scanHistoryLimit("M1")).toBe(43_202);
    expect(scanHistoryLimit("M5")).toBe(8_642);
    expect(scanHistoryLimit("M15")).toBe(2_882);
    expect(scanHistoryLimit("1D")).toBe(367);
  });

  it("rejects unsupported timeframes consistently", () => {
    expect(() => scanHistoryLimit("M2")).toThrow(/Unsupported timeframe/);
  });
});
