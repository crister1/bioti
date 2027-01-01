import { describe, expect, it } from "vitest";
import { ALL_MATRICES } from "./matrix";
import { runBacktest } from "./backtest";
import type { Candle, Mode, Timeframe } from "./types";

const ENABLED = process.env.BIOTI_REAL_MARKET_BENCHMARK === "1";
const WINDOW_MS = 30 * 24 * 60 * 60 * 1_000;

const INTERVALS: Record<Timeframe, { api: string; ms: number }> = {
  M1: { api: "1m", ms: 60_000 },
  M5: { api: "5m", ms: 300_000 },
  M15: { api: "15m", ms: 900_000 },
  M30: { api: "30m", ms: 1_800_000 },
  "1H": { api: "60m", ms: 3_600_000 },
  "4H": { api: "4h", ms: 14_400_000 },
  "1D": { api: "1d", ms: 86_400_000 },
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Fetch actual BTCUSDT spot klines from MEXC. This benchmark deliberately does not
 * generate, aggregate, interpolate, or otherwise synthesize candles.
 */
async function fetchRealMexcCandles(timeframe: Timeframe, now: number): Promise<Candle[]> {
  const { api, ms } = INTERVALS[timeframe];
  const endExclusive = Math.floor(now / ms) * ms;
  const startInclusive = endExclusive - WINDOW_MS;
  const byTimestamp = new Map<number, Candle>();
  let pageEnd = endExclusive;
  let pages = 0;

  while (pageEnd > startInclusive) {
    if (++pages > 100) throw new Error(`MEXC pagination safety stop for ${timeframe}`);
    const pageStart = Math.max(startInclusive, pageEnd - ms * 500);
    const params = new URLSearchParams({
      symbol: "BTCUSDT",
      interval: api,
      limit: "500",
      startTime: String(pageStart),
      endTime: String(pageEnd - 1),
    });

    let rows: unknown[][] | undefined;
    let lastError: Error | undefined;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const response = await fetch(`https://api.mexc.com/api/v3/klines?${params}`, {
          signal: AbortSignal.timeout(30_000),
        });
        if (!response.ok) throw new Error(`MEXC HTTP ${response.status} for ${timeframe}`);
        rows = (await response.json()) as unknown[][];
        break;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (attempt < 3) await sleep(500 * 2 ** attempt);
      }
    }
    if (!rows) throw lastError ?? new Error(`MEXC request failed for ${timeframe}`);
    if (rows.length === 0) break;

    for (const row of rows) {
      const ts = Number(row[0]);
      if (!Number.isFinite(ts) || ts < startInclusive || ts >= endExclusive) continue;
      byTimestamp.set(ts, {
        ts,
        open: Number(row[1]),
        high: Number(row[2]),
        low: Number(row[3]),
        close: Number(row[4]),
        volume: Number(row[5]),
      });
    }

    const oldest = Math.min(...rows.map((row) => Number(row[0])).filter(Number.isFinite));
    if (!Number.isFinite(oldest) || oldest >= pageEnd) {
      throw new Error(`MEXC pagination did not move backwards for ${timeframe}`);
    }
    pageEnd = oldest;
    await sleep(100);
  }

  const candles = [...byTimestamp.values()].sort((a, b) => a.ts - b.ts);
  if (candles.length === 0) throw new Error(`MEXC returned no BTCUSDT ${timeframe} candles`);
  const first = candles[0].ts;
  const last = candles[candles.length - 1].ts;
  if (first > startInclusive + ms || last < endExclusive - 2 * ms) {
    throw new Error(
      `Incomplete ${timeframe} history: ${candles.length} bars, first=${new Date(first).toISOString()}, last=${new Date(last).toISOString()}`,
    );
  }
  return candles;
}

const maxGapBars = (candles: Candle[], intervalMs: number) => {
  let max = 0;
  for (let i = 1; i < candles.length; i++) {
    max = Math.max(max, Math.round((candles[i].ts - candles[i - 1].ts) / intervalMs) - 1);
  }
  return max;
};

describe("Backtester real-market performance benchmark", () => {
  it.skipIf(!ENABLED)(
    "profiles all matrices and modes on 30 days of native MEXC BTCUSDT candles",
    async () => {
      const now = Date.now();
      const timeframes = [...new Set(ALL_MATRICES.flatMap((m) => [m.ltf, m.mtf, m.htf]))];
      const feeds = new Map<Timeframe, Candle[]>();

      // Sequential paging avoids bursting the public exchange endpoint.
      for (const timeframe of timeframes) {
        const candles = await fetchRealMexcCandles(timeframe, now);
        feeds.set(timeframe, candles);
        console.info(
          "[real-market:feed]",
          JSON.stringify({
            exchange: "MEXC spot",
            symbol: "BTCUSDT",
            timeframe,
            candles: candles.length,
            firstTs: candles[0].ts,
            lastTs: candles[candles.length - 1].ts,
            maxGapBars: maxGapBars(candles, INTERVALS[timeframe].ms),
          }),
        );
      }

      const reports: Array<Record<string, unknown>> = [];
      for (const matrix of ALL_MATRICES) {
        for (const mode of ["strict", "frequency"] as Mode[]) {
          const ltf = feeds.get(matrix.ltf)!;
          const result = runBacktest({
            symbol: "BTCUSDT",
            matrix,
            mode,
            candles: ltf,
            mtfCandles: feeds.get(matrix.mtf)!,
            htfCandles: feeds.get(matrix.htf)!,
            profile: true,
          });
          const diagnostics = result.diagnostics!;
          const report = {
            exchange: "MEXC spot",
            symbol: "BTCUSDT",
            matrix: matrix.name,
            mode,
            ltf: matrix.ltf,
            mtf: matrix.mtf,
            htf: matrix.htf,
            ltfCandlesAvailable: ltf.length,
            engineCalls: diagnostics.engineCalls,
            maxLtfWindow: diagnostics.maxLtfWindow,
            totalLtfCandlesEvaluated: diagnostics.totalLtfCandlesEvaluated,
            totalMs: diagnostics.totalMs,
            engineMs: diagnostics.engineMs,
            cutoffMs: diagnostics.cutoffMs,
            nonEngineLoopMs: diagnostics.nonEngineLoopMs,
            pipelineStageMs: diagnostics.pipelineStageMs,
            pipelineStageCalls: diagnostics.pipelineStageCalls,
            cacheHits: diagnostics.pipelineCacheHits,
            cacheMisses: diagnostics.pipelineCacheMisses,
            signalsScored: result.signalsScored,
            qualifiedSignals: result.qualifiedSignals,
            // Surface the exact first-stage and all-condition blockers alongside
            // performance timings so a zero-trade run is diagnosable, not opaque.
            institutionalRejections: result.institutionalRejections,
            institutionalRejectionConditions: result.institutionalRejectionConditions,
            filteredSetups: result.filteredSetups,
            noFillSetups: result.noFillSetups,
            slBeforeEntry: result.slBeforeEntry,
            tp2BeforeEntry: result.tp2BeforeEntry,
            duplicateSetupsSkipped: result.duplicateSetupsSkipped,
            busySkips: result.busySkips,
            trades: result.totalTrades,
          };
          reports.push(report);
          console.info("[real-market:backtest]", JSON.stringify(report));
          expect(diagnostics.engineCalls).toBeGreaterThan(0);
          expect(diagnostics.maxLtfWindow).toBeGreaterThan(0);
        }
      }

      expect(reports).toHaveLength(ALL_MATRICES.length * 2);
      console.info("[real-market:summary]", JSON.stringify(reports));
    },
    15 * 60 * 1_000,
  );
});
