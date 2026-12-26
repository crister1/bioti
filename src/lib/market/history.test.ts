import { describe, expect, it } from "vitest";
import { HISTORY_DAYS, SCAN_HISTORY_MAX_BARS, historyLimit, scanHistoryLimit } from "./history";

describe("scanner-specific history limits", () => {
  it("caps live screening without changing the full 30-day history request", () => {
    expect(HISTORY_DAYS).toBe(30);
    expect(scanHistoryLimit("M1")).toBe(SCAN_HISTORY_MAX_BARS);
    expect(scanHistoryLimit("M5")).toBe(SCAN_HISTORY_MAX_BARS);
    expect(scanHistoryLimit("1D")).toBe(32);
    expect(historyLimit("M1")).toBe(43_202);
    expect(historyLimit("M5")).toBe(8_642);
  });

  it("rejects unsupported timeframes consistently", () => {
    expect(() => scanHistoryLimit("M2")).toThrow(/Unsupported timeframe/);
  });
});
