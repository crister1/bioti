import { describe, expect, it } from "vitest";
import { ALL_MATRICES, MATRIX_B } from "./matrix";
import { closedLtfCandleCutoff, closedUpTo, createClosedFeedCursor, runBacktest, type BacktestOptions } from "./backtest";
import { createPipelineOptimizationCache, processSMCStream } from "./pipeline";
import type { Candle } from "./types";

const flatCandles = (count: number): Candle[] =>
  Array.from({ length: count }, (_, i) => ({
    ts: 1_700_000_000_000 + i * 300_000,
    open: 100,
    high: 101,
    low: 99,
    close: 100,
    volume: 100,
  }));

const runProfile = (matrix: BacktestOptions["matrix"], count: number) =>
  runBacktest({
    symbol: "PROFILE/USDT",
    matrix,
    mode: "strict",
    candles: flatCandles(count),
    profile: true,
  });

describe("Backtester performance forensics", () => {
  it("reuses growing closed-feed prefixes without look-ahead or candle loss", () => {
    const feed = flatCandles(40);
    const cursor = createClosedFeedCursor(feed);
    let previous: Candle[] | undefined;
    for (let i = 0; i < 40; i++) {
      const cutoff = feed[i].ts + 300_000;
      const actual = cursor(cutoff);
      const expected = closedUpTo(feed, cutoff);
      expect(actual).toEqual(expected);
      if (actual) {
        expect(actual[actual.length - 1].ts + 300_000).toBeLessThanOrEqual(cutoff + 1);
        if (previous) expect(actual).toBe(previous);
        previous = actual;
      }
    }
    expect(previous).toHaveLength(40);
  });

  it("uses the provider timeframe to exclude forming bars when only one or two candles exist", () => {
    const baseTs = 1_700_000_000_000;
    const one = [{ ...flatCandles(1)[0], ts: baseTs }];
    expect(closedUpTo(one, baseTs + 30 * 60_000, "1H")).toBeUndefined();
    expect(closedUpTo(one, baseTs + 60 * 60_000, "1H")).toEqual(one);

    const two = [
      { ...one[0], ts: baseTs },
      { ...one[0], ts: baseTs + 15 * 60_000 },
    ];
    expect(closedUpTo(two, baseTs + 15 * 60_000, "M15")).toEqual([two[0]]);
    expect(closedUpTo(two, baseTs + 30 * 60_000, "M15")).toEqual(two);

    const cursor = createClosedFeedCursor(one, "1H");
    expect(cursor(baseTs + 30 * 60_000)).toBeUndefined();
    expect(cursor(baseTs + 60 * 60_000)).toEqual(one);
  });

  it("includes higher-timeframe candles that closed with the last evaluated LTF bar", () => {
    const baseTs = 1_700_000_000_000;
    const lastClosedLtf = { ...flatCandles(1)[0], ts: baseTs };
    const mtf = Array.from({ length: 3 }, (_, i) => ({
      ...lastClosedLtf,
      ts: baseTs - 40 * 60_000 + i * 15 * 60_000,
    }));

    const correctCutoff = closedLtfCandleCutoff(lastClosedLtf, "M5");
    expect(correctCutoff).toBe(baseTs + 5 * 60_000);
    expect(closedUpTo(mtf, correctCutoff)).toHaveLength(3);
    // The former open-time cutoff omitted the final MTF bar even though it
    // closed exactly when the evaluated M5 bar closed.
    expect(closedUpTo(mtf, lastClosedLtf.ts)).toHaveLength(2);
  });

  it("memoizes only unchanged provider prefixes and preserves pipeline results", () => {
    const ltf = flatCandles(40);
    const mtf = flatCandles(40);
    const htf = flatCandles(40);
    const cache = createPipelineOptimizationCache();
    const run = (
      optimizationCache?: ReturnType<typeof createPipelineOptimizationCache>,
      profileDiagnostics?: { stageMs: Record<string, number>; stageCalls: Record<string, number> },
    ) => processSMCStream({
        symbol: "PROFILE/USDT",
        matrix: MATRIX_B,
        mode: "strict",
        ltfCandles: ltf,
        mtfCandles: mtf,
        htfCandles: htf,
        requirePoiReach: false,
        optimizationCache,
        profileDiagnostics,
      });

    const uncached = run();
    const profileDiagnostics = { stageMs: {} as Record<string, number>, stageCalls: {} as Record<string, number> };
    const firstCached = run(cache, profileDiagnostics);
    expect(firstCached).toEqual(uncached);
    expect(profileDiagnostics.stageCalls.timeframeViews).toBeUndefined();
    const repeated = run(cache);
    expect(repeated).toEqual(uncached);
    expect(cache.hits).toBeGreaterThan(0);

    // Appending a newly closed provider candle must invalidate that feed's cached result.
    mtf.push({ ...mtf[mtf.length - 1], ts: mtf[mtf.length - 1].ts + 300_000 });
    htf.push({ ...htf[htf.length - 1], ts: htf[htf.length - 1].ts + 300_000 });
    const afterFeedClose = run(cache);
    expect(afterFeedClose).toEqual(run());
    expect(cache.misses).toBeGreaterThan(0);
  });


  it("uses the prefix cache in a chronological backtest with native provider feeds", () => {
    const baseTs = 1_700_000_000_000;
    const makeFeed = (count: number, interval: number): Candle[] =>
      Array.from({ length: count }, (_, i) => ({
        ts: baseTs + i * interval,
        open: 100,
        high: 101,
        low: 99,
        close: 100,
        volume: 100,
      }));
    const result = runBacktest({
      symbol: "PROFILE/USDT",
      matrix: MATRIX_B,
      mode: "strict",
      candles: flatCandles(1_500),
      mtfCandles: makeFeed(600, 15 * 60_000),
      htfCandles: makeFeed(160, 60 * 60_000),
      profile: true,
    });
    expect(result.diagnostics!.engineCalls).toBe(1_487);
    expect(result.diagnostics!.pipelineCacheHits).toBeGreaterThan(0);
    expect(result.diagnostics!.pipelineCacheMisses).toBeGreaterThan(0);
    console.info("[backtester-forensics:native-feed-cache]", JSON.stringify({
      engineCalls: result.diagnostics!.engineCalls,
      cacheHits: result.diagnostics!.pipelineCacheHits,
      cacheMisses: result.diagnostics!.pipelineCacheMisses,
      totalMs: result.diagnostics!.totalMs,
    }));
  });

  it("processes the complete 30-day M5 history without a lookback cap", () => {
    const baseTs = 1_700_000_000_000;
    const makeFeed = (count: number, interval: number): Candle[] =>
      Array.from({ length: count }, (_, i) => ({
        ts: baseTs + i * interval,
        open: 100,
        high: 101,
        low: 99,
        close: 100,
        volume: 100,
      }));
    const result = runBacktest({
      symbol: "PROFILE/USDT",
      matrix: MATRIX_B,
      mode: "strict",
      candles: flatCandles(8_640), // 30 days × 288 M5 bars.
      mtfCandles: makeFeed(2_880, 15 * 60_000),
      htfCandles: makeFeed(720, 60 * 60_000),
      profile: true,
    });
    expect(result.diagnostics!.engineCalls).toBe(8_627);
    expect(result.diagnostics!.maxLtfWindow).toBe(8_638);
    expect(result.diagnostics!.totalLtfCandlesEvaluated).toBe((8_638 * 8_639) / 2);
    expect(result.diagnostics!.pipelineCacheHits).toBeGreaterThan(0);
    console.info("[backtester-forensics:30-day]", JSON.stringify({
      candles: 8_640,
      engineCalls: result.diagnostics!.engineCalls,
      maxLtfWindow: result.diagnostics!.maxLtfWindow,
      cacheHits: result.diagnostics!.pipelineCacheHits,
      cacheMisses: result.diagnostics!.pipelineCacheMisses,
      totalMs: result.diagnostics!.totalMs,
    }));
  }, 120_000);

  it("reports call counts and stage timings without changing the backtest result", () => {
    const candles = flatCandles(96);
    const base = {
      symbol: "PROFILE/USDT",
      matrix: MATRIX_B,
      mode: "strict" as const,
      candles,
    };
    const plain = runBacktest(base);
    const profiled = runBacktest({ ...base, profile: true });
    const d = profiled.diagnostics;

    expect(d).toBeDefined();
    expect(d!.engineCalls).toBe(94);
    expect(d!.loopIterations).toBe(94);
    expect(d!.totalLtfCandlesEvaluated).toBe((94 * 95) / 2);
    expect(d!.maxLtfWindow).toBe(94);
    expect(d!.totalMs).toBeGreaterThanOrEqual(d!.engineMs);
    expect(d!.pipelineStageCalls.buildPOI).toBe(d!.engineCalls * 2);
    expect(d!.pipelineStageCalls.institutionalStateMachine).toBe(d!.engineCalls);
    // Flat candles never tap a valid protected POI, so the POI-gated structure
    // detectors must not run. Keep this assertion aligned with the live pipeline.
    expect(d!.pipelineStageCalls.choch).toBeUndefined();
    expect(d!.pipelineStageCalls.latestChoch).toBeUndefined();
    expect(d!.pipelineStageMs.institutionalStateMachine).toBeGreaterThanOrEqual(0);
    expect(d!.pipelineStageMs.pdArrayEngine).toBeGreaterThanOrEqual(0);
    expect(profiled.trades).toEqual(plain.trades);
    expect(profiled.signalsScored).toBe(plain.signalsScored);
    expect(profiled.qualifiedSignals).toBe(plain.qualifiedSignals);
  });

  it("captures a comparable baseline for every supported matrix", () => {
    const reports = ALL_MATRICES.map((matrix) => {
      const result = runProfile(matrix, 120);
      expect(result.diagnostics?.matrix).toBe(matrix.name);
      expect(result.diagnostics?.engineCalls).toBe(118);
      return result.diagnostics!;
    });

    // Emit raw measurements for CI artifacts/logs; deliberately no flaky wall-clock threshold.
    console.info("[backtester-forensics:matrix-baseline]", JSON.stringify(reports));
    for (const report of reports) {
      expect(report.pipelineStageCalls.institutionalStateMachine).toBe(report.engineCalls);
      expect(report.pipelineStageCalls.buildPOI).toBe(report.engineCalls * 2);
    }
    expect(reports.map((report) => report.matrix)).toEqual(["A", "B", "C", "D"]);
  });

  it("exposes how full-history candle work scales as the run grows", () => {
    const reports = [128, 256, 512].map((count) => {
      const result = runProfile(MATRIX_B, count);
      return {
        candles: count,
        ...result.diagnostics!,
      };
    });

    console.info("[backtester-forensics:scaling-baseline]", JSON.stringify(reports));
    expect(reports[2].pipelineStageCalls.institutionalStateMachine).toBe(reports[2].engineCalls);
    expect(reports[2].pipelineStageMs).toBeDefined();
    expect(reports.map((report) => report.totalLtfCandlesEvaluated)).toEqual([
      (126 * 127) / 2,
      (254 * 255) / 2,
      (510 * 511) / 2,
    ]);
    expect(reports[2].totalLtfCandlesEvaluated).toBeGreaterThan(reports[0].totalLtfCandlesEvaluated * 10);
  });
});
