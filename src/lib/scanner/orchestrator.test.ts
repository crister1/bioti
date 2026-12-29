import { describe, expect, it } from "vitest";
import { DEFAULT_CONCURRENCY, SCAN_PAIR_COMPLETION_GAP_MS, evaluateHTFMacroScreen, STAGE1_MIN_HTF_BARS } from "./orchestrator";
import { getOhlcvCacheTtlMs } from "./ohlcv-rate-safe";
import type { Candle } from "@/lib/smc/types";

function flatCandles(count: number): Candle[] {
  return Array.from({ length: count }, (_, i) => ({
    ts: i * 60_000,
    open: 100,
    high: 101,
    low: 99,
    close: 100,
    volume: 10,
  }));
}

describe("scanner Stage-1 macro screen", () => {
  it("does not qualify insufficient HTF history", () => {
    const result = evaluateHTFMacroScreen(flatCandles(STAGE1_MIN_HTF_BARS - 1));
    expect(result.pass).toBe(false);
    expect(result.atr).toBe(0);
  });

  it.each(Array.from({ length: 15 }, (_, i) => i + 1))(
    "handles %s available HTF candles without assuming a 16th previous bar",
    (count) => {
      const result = evaluateHTFMacroScreen(flatCandles(count));
      expect(result.atr).toBeGreaterThan(0);
      expect(result.pass).toBe(false);
    },
  );

  it("passes when a confirmed recent swing level is tapped", () => {
    const candles = flatCandles(40);
    candles[30] = { ...candles[30], high: 105 };
    candles[34] = { ...candles[34], high: 105.1 };
    const result = evaluateHTFMacroScreen(candles);
    expect(result.pass).toBe(true);
    expect(result.atr).toBeGreaterThan(0);
  });

  it("does not pass a flat market with no confirmed swing interaction", () => {
    const result = evaluateHTFMacroScreen(flatCandles(40));
    expect(result.pass).toBe(false);
  });
});

describe("timeframe-aware OHLCV cache TTL", () => {
  const request = (timeframe: string, symbol = "ETH/USDT") => ({
    data: { symbol, assetType: "crypto", timeframe, limit: 100 },
  });

  it("uses the fast tier for M1 and M5", () => {
    expect(getOhlcvCacheTtlMs(request("M1"))).toBe(20_000);
    expect(getOhlcvCacheTtlMs(request("M5"))).toBe(20_000);
  });

  it("uses the intermediate tier for M15, M30 and 1H", () => {
    expect(getOhlcvCacheTtlMs(request("M15"))).toBe(120_000);
    expect(getOhlcvCacheTtlMs(request("M30"))).toBe(120_000);
    expect(getOhlcvCacheTtlMs(request("1H"))).toBe(120_000);
  });

  it("uses the macro tier for 4H and 1D", () => {
    expect(getOhlcvCacheTtlMs(request("4H"))).toBe(600_000);
    expect(getOhlcvCacheTtlMs(request("1D"))).toBe(600_000);
  });

  it("keeps live BTC context fresh while caching deep BTC history separately", () => {
    expect(getOhlcvCacheTtlMs(request("1H", "BTC/USDT"))).toBe(15_000);
    expect(getOhlcvCacheTtlMs({ data: { symbol: "BTC/USDT", assetType: "crypto", timeframe: "1H", limit: 2_882 } })).toBe(300_000);
    expect(getOhlcvCacheTtlMs(request("4H", "XBTUSD"))).toBe(15_000);
  });
});

describe("deep-history cache tier", () => {
  it("keeps full-history requests warm longer than live scan requests", () => {
    expect(getOhlcvCacheTtlMs({ data: { symbol: "ETH/USDT", assetType: "crypto", timeframe: "M1", limit: 1_000 } })).toBe(20_000);
    expect(getOhlcvCacheTtlMs({ data: { symbol: "ETH/USDT", assetType: "crypto", timeframe: "M1", limit: 43_202 } })).toBe(300_000);
  });
});

describe("scanner throughput guardrails", () => {
  it("defaults to ten concurrent symbol workers and caps completed pairs at two per second", () => {
    expect(DEFAULT_CONCURRENCY).toBe(10);
    expect(SCAN_PAIR_COMPLETION_GAP_MS).toBe(500);
  });
});
