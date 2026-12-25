import { describe, expect, it } from "vitest";
import { buildSharedScanCacheKey, CONFLUENCE_MIN, scannerHistoryLimit } from "./orchestrator";

describe("scanner authorization thresholds", () => {
  it("matches the Core SMC score required for scanner confirmation", () => {
    expect(CONFLUENCE_MIN).toBe(60);
  });
});

describe("buildSharedScanCacheKey", () => {
  const base = {
    symbol: "BTC/USDT",
    assetType: "crypto",
    pythSymbol: "BTC/USD",
    matrix: "C",
    mode: "strict" as const,
  };

  it("is stable for identical instrument and scan settings", () => {
    expect(buildSharedScanCacheKey(base)).toBe(buildSharedScanCacheKey({ ...base }));
  });

  it("separates cache entries by asset type and provider symbol", () => {
    const key = buildSharedScanCacheKey(base);
    expect(buildSharedScanCacheKey({ ...base, assetType: "forex" })).not.toBe(key);
    expect(buildSharedScanCacheKey({ ...base, pythSymbol: "BTC/USD:ALT" })).not.toBe(key);
  });

  it("separates matrix and mode results", () => {
    const key = buildSharedScanCacheKey(base);
    expect(buildSharedScanCacheKey({ ...base, matrix: "D" })).not.toBe(key);
    expect(buildSharedScanCacheKey({ ...base, mode: "frequency" })).not.toBe(key);
  });
});

describe("scanner native history window", () => {
  it("requests 30 days of candles plus two boundary bars on every timeframe", () => {
    expect(scannerHistoryLimit("M5")).toBe(8642);
    expect(scannerHistoryLimit("M15")).toBe(2882);
    expect(scannerHistoryLimit("M30")).toBe(1442);
    expect(scannerHistoryLimit("1H")).toBe(722);
    expect(scannerHistoryLimit("4H")).toBe(182);
    expect(scannerHistoryLimit("1D")).toBe(32);
  });

  it("rejects unsupported timeframe identifiers", () => {
    expect(() => scannerHistoryLimit("2H")).toThrow("Unsupported scanner timeframe");
  });
});
