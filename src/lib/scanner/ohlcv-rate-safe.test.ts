import { describe, expect, it, vi } from "vitest";
import type { Candle } from "@/lib/smc/types";
import { createRateSafeOhlcvFetcher } from "./ohlcv-rate-safe";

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
});
