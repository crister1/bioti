import { describe, expect, it } from "vitest";
import { buildSharedScanCacheKey, CONFLUENCE_MIN } from "./orchestrator";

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
