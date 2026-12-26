import { describe, expect, it, vi } from "vitest";
import type { Candle } from "@/lib/smc/types";
import { classifyOhlcvFailure, createRateSafeOhlcvFetcher, getOhlcvDiagnostics, recordOhlcvRetry, recordScannerCacheHit, recordScannerCoalescedRequest, OHLCV_MAX_IN_FLIGHT, OHLCV_MIN_START_GAP_MS, OHLCV_REQUEST_TIMEOUT_MS } from "./ohlcv-rate-safe";
import { isTransientOhlcvError } from "./orchestrator";

const candle: Candle = { ts: 1_700_000_000_000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 };

describe("Active Execution rate-safe OHLCV fetcher", () => {
  it("coalesces identical in-flight requests and reuses the fresh full-history result", async () => {
    const provider = vi.fn(async () => ({ candles: [candle] }));
    const fetch = createRateSafeOhlcvFetcher(provider);
    const args = {
      data: { symbol: "CACHE-TEST/USDT", assetType: "crypto", timeframe: "M15", limit: 2_882 },
    };

    const [first, concurrent] = await Promise.all([fetch(args), fetch(args)]);
    const cached = await fetch(args);

    expect(provider).toHaveBeenCalledTimes(1);
    expect(first.candles).toEqual([candle]);
    expect(concurrent.candles).toEqual([candle]);
    expect(cached.candles).toEqual([candle]);
  });

  it("does not share cache entries across different provider identities", async () => {
    const provider = vi.fn(async () => ({ candles: [candle] }));
    const fetch = createRateSafeOhlcvFetcher(provider);
    const common = { symbol: "CACHE-IDENTITY-TEST", timeframe: "1D", limit: 32 };
    await fetch({ data: { ...common, assetType: "crypto" } });
    await fetch({ data: { ...common, assetType: "forex", pythSymbol: "FX.TEST/QUOTE" } });

    expect(provider).toHaveBeenCalledTimes(2);
  });
  it("rejects a provider request that never settles instead of holding a queue slot forever", async () => {
    vi.useFakeTimers();
    // Move beyond the process-wide queue's previous start timestamp so this job starts immediately.
    vi.setSystemTime(Date.now() + 1_000);
    try {
      const provider = vi.fn(() => new Promise<{ candles: Candle[] }>(() => {}));
      const fetch = createRateSafeOhlcvFetcher(provider);
      const pending = fetch({
        data: { symbol: "HUNG-REQUEST-TEST", assetType: "crypto", timeframe: "M5", limit: 100 },
      });
      // Let the queue pump start the provider request and arm its deadline.
      await Promise.resolve();
      const rejection = expect(pending).rejects.toThrow(/OHLCV request timed out/);
      await vi.advanceTimersByTimeAsync(OHLCV_REQUEST_TIMEOUT_MS);
      await rejection;
      expect(provider).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("scanner retry classification", () => {
  it("retries rate limits, provider 5xx responses and network transport failures", () => {
    expect(isTransientOhlcvError(new Error("MEXC 429"))).toBe(true);
    expect(isTransientOhlcvError(new Error("Bitget 503"))).toBe(true);
    expect(isTransientOhlcvError(new TypeError("Failed to fetch"))).toBe(true);
  });

  it("does not retry timeouts or permanent provider errors", () => {
    expect(isTransientOhlcvError(new Error("OHLCV request timed out after 25000ms"))).toBe(false);
    expect(isTransientOhlcvError(new Error("MEXC 400"))).toBe(false);
    expect(isTransientOhlcvError(new Error("invalid timeframe"))).toBe(false);
  });
});


describe("OHLCV performance diagnostics", () => {
  it("counts provider requests, cache hits and coalesced requests", async () => {
    const before = getOhlcvDiagnostics();
    const provider = vi.fn(async () => ({ candles: [candle] }));
    const fetch = createRateSafeOhlcvFetcher(provider);
    const args = {
      data: { symbol: "PROFILE-COUNTER-TEST/USDT", assetType: "crypto", timeframe: "M15", limit: 777 },
    };

    await fetch(args);
    await fetch(args);
    const after = getOhlcvDiagnostics();

    expect(provider).toHaveBeenCalledTimes(1);
    expect(after.requestsStarted - before.requestsStarted).toBe(1);
    expect(after.requestsCompleted - before.requestsCompleted).toBe(1);
    expect(after.cacheHits - before.cacheHits).toBe(1);
    expect(after.byTimeframe.M15.requests - (before.byTimeframe.M15?.requests ?? 0)).toBe(1);
    expect(after.byTimeframe.M15.providerMs).toBeGreaterThanOrEqual(before.byTimeframe.M15?.providerMs ?? 0);
  });
});

describe("OHLCV queue capacity", () => {
  it("uses a cautious seven-request cap without relaxing provider start spacing", () => {
    expect(OHLCV_MAX_IN_FLIGHT).toBe(7);
    expect(OHLCV_MIN_START_GAP_MS).toBe(150);
  });
});

describe("scanner-local cache diagnostic accounting", () => {
  it("includes per-scan cache reuse and in-flight joins in global diagnostics", () => {
    const before = getOhlcvDiagnostics();
    recordScannerCacheHit();
    recordScannerCoalescedRequest();
    const after = getOhlcvDiagnostics();
    expect(after.cacheHits - before.cacheHits).toBe(1);
    expect(after.coalescedRequests - before.coalescedRequests).toBe(1);
  });
});

describe("scanner retry diagnostics", () => {
  it("counts transient retry attempts separately from failed requests", () => {
    const before = getOhlcvDiagnostics();
    recordOhlcvRetry();
    const after = getOhlcvDiagnostics();
    expect(after.retryAttempts - before.retryAttempts).toBe(1);
    expect(after.requestsFailed).toBe(before.requestsFailed);
  });
});

describe("OHLCV failure classification", () => {
  it("classifies HTTP, timeout, and network failures", () => {
    expect(classifyOhlcvFailure(new Error("HTTP 429 rate limit"))).toBe("rateLimit");
    expect(classifyOhlcvFailure(new Error("HTTP 503 service unavailable"))).toBe("server");
    expect(classifyOhlcvFailure(new Error("HTTP 400 bad request"))).toBe("client");
    expect(classifyOhlcvFailure(new Error("OHLCV request timed out"))).toBe("timeout");
    expect(classifyOhlcvFailure(Object.assign(new Error("socket reset"), { code: "ECONNRESET" }))).toBe("network");
    expect(classifyOhlcvFailure(new Error("unexpected response"))).toBe("other");
  });
});
