import { describe, expect, it } from "vitest";
import type { BacktestResult } from "./backtest";
import type { Candle } from "./types";
import { buildBacktestSnapshotId, buildControlledComparisonReport } from "./backtest-comparison";

const candles: Candle[] = [
  { ts: 1, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 },
  { ts: 2, open: 1.5, high: 2.5, low: 1, close: 2, volume: 12 },
];
const result = (r: number[]): BacktestResult => ({
  trades: r.map((value, i) => ({
    ts: i + 1, signalTs: i + 1, resolvedTs: i + 2, direction: "LONG",
    entry: 1, sl: 0.5, tp1: 2, tp: 3, exit: value > 0 ? 2 : 0.5,
    outcome: value > 0 ? "WIN" : "LOSS", exitReason: value > 0 ? "TP1" : "SL",
    tp1Touched: value > 0, hitTP1: value > 0, timedOut: false, unfilledRunner: false, r: value,
  })),
  winRate: r.filter(v => v > 0).length / Math.max(1, r.length) * 100,
  profitFactor: 1, totalTrades: r.length, avgR: r.reduce((a,b)=>a+b,0) / Math.max(1,r.length),
  equityCurve: r.map((value, i) => ({ ts: i + 1, equity: r.slice(0, i + 1).reduce((a,b)=>a+b,0) })),
  signalsScored: 1, qualifiedSignals: 1, filteredSetups: 0, noFillSetups: 0,
  slHits: 0, tp1Hits: 0, tp1Touches: 0, tp2Hits: 0, timedOutTrades: 0, unfilledRunners: 0,
});

describe("controlled historical comparison", () => {
  it("creates a deterministic fingerprint from provider-native candle streams", () => {
    const input = { symbol: "BTC/USDT", matrix: "C", streams: [{ timeframe: "M5", provider: "mexc", candles }] };
    expect(buildBacktestSnapshotId(input)).toBe(buildBacktestSnapshotId(input));
    expect(buildBacktestSnapshotId(input)).not.toBe(buildBacktestSnapshotId({ ...input, streams: [{ ...input.streams[0], candles: candles.slice(1) }] }));
  });

  it("compares both modes only when they share the exact same snapshot", () => {
    const snapshotId = buildBacktestSnapshotId({ symbol: "BTC/USDT", matrix: "C", streams: [{ timeframe: "M5", provider: "mexc", candles }] });
    const report = buildControlledComparisonReport({
      snapshotId, baselineSnapshotId: snapshotId, candidateSnapshotId: snapshotId,
      symbol: "BTC/USDT", matrix: "C", provider: "mexc", from: 1, to: 2,
      strict: result([1, -1]), frequency: result([1, 1]),
    });
    expect(report.delta.trades).toBe(0);
    expect(report.delta.winRate).toBe(50);
    expect(report.delta.netR).toBe(2);
    expect(report.method).toBe("SAME_NATIVE_SNAPSHOT");
  });

  it("refuses mismatched snapshots and invalid provider windows", () => {
    expect(() => buildControlledComparisonReport({
      snapshotId: "a", baselineSnapshotId: "a", candidateSnapshotId: "b",
      symbol: "BTC/USDT", matrix: "C", provider: "mexc", from: 1, to: 2,
      strict: result([1]), frequency: result([1]),
    })).toThrow(/same exact native candle snapshot/);
    expect(() => buildControlledComparisonReport({
      snapshotId: "a", baselineSnapshotId: "a", candidateSnapshotId: "a",
      symbol: "BTC/USDT", matrix: "C", provider: "none", from: 2, to: 1,
      strict: result([1]), frequency: result([1]),
    })).toThrow(/provider identity or shared history window/);
  });
});
