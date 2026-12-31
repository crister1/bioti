/**
 * Scanner orchestration layer.
 *
 * Streams validated setups as soon as each pair passes validation — it never waits for the
 * batch (or the universe) to finish. Existing engine logic (matrices, modes, backtester,
 * independent Core SMC 35/35 gate) is consumed as-is and never modified here.
 */
import { ALL_MATRICES } from "@/lib/smc/matrix";
import { closedUpTo } from "@/lib/smc/matrix";
import { loadBtcCandles, needsBtcFilter } from "@/lib/smc/btc-context";
import { processSMCStream } from "@/lib/smc/pipeline";
import type { Candle, Mode, TimeframeMatrix } from "@/lib/smc/types";
import { historyLimit, scanHistoryLimit } from "@/lib/market/history";
import type { MarketSymbol } from "@/lib/market/symbol-types";
import { loadPatternOutcomes, savePatternOutcomes, type PatternScope } from "@/lib/smc/pattern-memory";
import { getOhlcvDiagnostics, recordScannerCacheHit, recordScannerCoalescedRequest } from "./ohlcv-rate-safe";

export const CORE_SMC_MIN = 35;
export const WIN_RATE_MIN = 70;

/** A cached or persisted setup is not trusted without explicit Core SMC authorization. */
export function isValidatedSetup(setup: Pick<ValidatedSetup, "score" | "winRate" | "coreSMCValid">): boolean {
  return setup.coreSMCValid === true
    && Number.isFinite(setup.score)
    && setup.score >= CORE_SMC_MIN
    && Number.isFinite(setup.winRate)
    && setup.winRate >= WIN_RATE_MIN;
}

export const BATCH_SIZE = 100;
export const DEFAULT_CONCURRENCY = 10;
export const SCAN_PAIR_COMPLETION_GAP_MS = 500;
export const STAGE1_DEFAULT_MODE: "shadow" | "filter" = "shadow";
export const STAGE1_MIN_HTF_BARS = 1;
export const STAGE1_ATR_MULTIPLIER = 1.5;

const timeframeTtlMs = (timeframe: string, symbol?: string) => {
  const normalized = symbol?.toUpperCase().replace(/[^A-Z0-9]/g, "") ?? "";
  if (normalized.startsWith("BTC") || normalized.startsWith("XBT") || normalized.startsWith("WBTC")) return 15_000;
  if (timeframe === "M1" || timeframe === "M5") return 20_000;
  if (timeframe === "M15" || timeframe === "M30" || timeframe === "1H") return 120_000;
  if (timeframe === "4H" || timeframe === "1D") return 600_000;
  return 20_000;
};

export interface ValidatedSetup {
  setupKey: string;
  symbol: string;
  assetType: string;
  pythSymbol?: string;
  matrix: string;
  ltf: string;
  mode: Mode;
  direction: string;
  score: number;
  winRate: number;
  /** Explicit proof that the independent Core SMC 35/35 gate passed. */
  coreSMCValid?: boolean;
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  rr: number;
  at: number;
  /** 3-Bar SCOB lifecycle: Pre-Entry → Confirmed, or ❌ ⚠️ CANCELLED TRADE (held 120 s). */
  phase?: "PRE_ENTRY" | "CONFIRMED" | "CANCELLED";
  cancelledAt?: number;
}

export interface ScanMetrics {
  startedAt: number;
  pairsScanned: number;
  apiCalls: number;
  errors: number;
  setupsEmitted: number;
  /** ms from scan start to the first validated setup. */
  timeToFirstSetup: number | null;
  pairsPerSecond: number;
  /** Matrix-level HTF screens evaluated (one symbol may be screened by four matrices). */
  stage1Evaluated: number;
  /** Screens that would continue to full analysis. */
  stage1Passed: number;
  /** Screens that would be discarded; in shadow mode they still continue to Stage 2. */
  pairsFilteredStage1: number;
  /** Stage-1 rejects that reached the full Core SMC evaluation with usable LTF/MTF data. */
  stage1RejectedEvaluated: number;
  /** Stage-1 rejects that nevertheless clear both Core SMC and the existing backtest gate. */
  stage1FalseNegatives: number;
}

export type ScanEvent =
  | { type: "setup"; setup: ValidatedSetup; metrics: ScanMetrics }
  | { type: "progress"; symbol: string; metrics: ScanMetrics }
  | { type: "error"; symbol: string; error: string; metrics: ScanMetrics }
  | { type: "done"; metrics: ScanMetrics };

export type OhlcvFetcher = (args: {
  data: { symbol: string; assetType: string; pythSymbol?: string; timeframe: string; limit: number };
}) => Promise<{ candles: Candle[] }>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A stalled shared-cache request must not block a symbol/matrix indefinitely. */
const SHARED_CACHE_READ_TIMEOUT_MS = 5_000;
async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Shared timeframe cache for one scan: 1H is fetched once for matrices B/C/D, 15m for A/C,
 * BTC once for the whole universe — instead of once per (pair, matrix). In-flight requests
 * are deduplicated, and results stay fresh for a short TTL so the recurring minute-scan
 * re-reads the same provider candles instead of hammering the APIs.
 */
function sharedTfFetcher(fetchOhlcv: OhlcvFetcher, calls: { n: number }): OhlcvFetcher {
  const fresh = new Map<string, { at: number; candles: Candle[] }>();
  const inflight = new Map<string, Promise<{ candles: Candle[] }>>();
  return (args) => {
    const key = `${args.data.symbol}|${args.data.assetType}|${args.data.pythSymbol ?? ""}|${args.data.timeframe}|${args.data.limit}`;
    const hit = fresh.get(key);
    const ttlMs = timeframeTtlMs(args.data.timeframe, args.data.symbol);
    if (hit && Date.now() - hit.at < ttlMs) {
      recordScannerCacheHit();
      return Promise.resolve({ candles: hit.candles });
    }
    let p = inflight.get(key);
    if (p) recordScannerCoalescedRequest();
    if (!p) {
      calls.n++;
      p = fetchOhlcv(args)
        .then((r) => {
          fresh.set(key, { at: Date.now(), candles: r.candles });
          inflight.delete(key);
          return r;
        })
        .catch((e) => {
          inflight.delete(key);
          throw e;
        });
      inflight.set(key, p);
    }
    return p;
  };
}

/** Retry only transient provider/network failures. Request timeouts are not retried. */
export function isTransientOhlcvError(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  if (!(error instanceof Error) || /timed out|timeout|abort|aborted/i.test(error.message)) return false;
  if (/(?:^|\D)(429|5\d\d)(?:\D|$)/.test(error.message)) return true;
  const code = (error as Error & { code?: string }).code;
  return !!code && /^(ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENETUNREACH|ETIMEDOUT)$/i.test(code);
}
async function withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      if (i === attempts - 1 || !isTransientOhlcvError(e)) break;
      await sleep(Math.min(8_000, 2 ** i * 500) + Math.random() * 250);
    }
  }
  throw lastErr;
}

/** Bounded-concurrency worker pool that pushes results into a streaming queue. */
async function pool<T>(items: T[], limit: number, worker: (item: T) => Promise<void>) {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const item = items[cursor++];
      await worker(item);
    }
  });
  await Promise.allSettled(runners);
}

export interface SharedScanCache {
  read: (cacheKey: string) => Promise<{ found: boolean; setup?: ValidatedSetup } | null>;
  write: (
    cacheKey: string,
    parts: { symbol: string; matrix: string; mode: string },
    entry: { found: boolean; setup?: ValidatedSetup },
  ) => Promise<void>;
}

export interface ScanOptions {
  pairs: MarketSymbol[];
  mode: Mode;
  volumeMultiplier: number;
  fetchOhlcv: OhlcvFetcher;
  concurrency?: number;
  signal?: AbortSignal;
  /** Cross-user result distribution: reuse a fresh scan instead of hitting the APIs again. */
  shared?: SharedScanCache;
  /** Defaults to shadow: measure early-discard candidates without suppressing full engine evaluation. */
  stage1Mode?: "shadow" | "filter";
}


/**
 * Conservative HTF-only macro screen. It does not identify or qualify institutional
 * POIs; it measures proximity to confirmed two-sided swing levels and recent interactions.
 * The result is advisory until shadow metrics demonstrate an acceptably low false-negative rate.
 */
export function evaluateHTFMacroScreen(candles: Candle[]): { pass: boolean; atr: number; nearestSwingDistance: number } {
  if (candles.length < STAGE1_MIN_HTF_BARS) {
    return { pass: false, atr: 0, nearestSwingDistance: Number.POSITIVE_INFINITY };
  }
  const ranges = candles.slice(-15).map((c, offset, recent) => {
    const previousClose = offset === 0 ? candles[candles.length - 16]?.close : recent[offset - 1].close;
    // With fewer than 16 native bars, the first available candle has no prior
    // close in this sample; use its own range instead of dereferencing undefined.
    return previousClose == null
      ? c.high - c.low
      : Math.max(c.high - c.low, Math.abs(c.high - previousClose), Math.abs(c.low - previousClose));
  });
  const atr = ranges.reduce((sum, value) => sum + value, 0) / ranges.length;
  if (!Number.isFinite(atr) || atr <= 0) {
    return { pass: false, atr: 0, nearestSwingDistance: Number.POSITIVE_INFINITY };
  }

  const lastIndex = candles.length - 1;
  const firstPivot = Math.max(2, candles.length - 12);
  const levels: Array<{ price: number; index: number; kind: "high" | "low" }> = [];
  for (let i = firstPivot; i <= lastIndex - 2; i++) {
    const c = candles[i];
    const isSwingHigh = c.high > candles[i - 1].high && c.high > candles[i - 2].high
      && c.high >= candles[i + 1].high && c.high >= candles[i + 2].high;
    const isSwingLow = c.low < candles[i - 1].low && c.low < candles[i - 2].low
      && c.low <= candles[i + 1].low && c.low <= candles[i + 2].low;
    if (isSwingHigh) levels.push({ price: c.high, index: i, kind: "high" });
    if (isSwingLow) levels.push({ price: c.low, index: i, kind: "low" });
  }

  const currentPrice = candles[lastIndex].close;
  let nearestSwingDistance = Number.POSITIVE_INFINITY;
  let recentLevelInteraction = false;
  for (const level of levels) {
    nearestSwingDistance = Math.min(nearestSwingDistance, Math.abs(currentPrice - level.price));
    const interactionStart = Math.max(level.index + 1, candles.length - 10);
    for (let i = interactionStart; i <= lastIndex; i++) {
      const bar = candles[i];
      if (level.kind === "high" ? bar.high >= level.price : bar.low <= level.price) {
        recentLevelInteraction = true;
        break;
      }
    }
  }

  return {
    pass: recentLevelInteraction || nearestSwingDistance <= STAGE1_ATR_MULTIPLIER * atr,
    atr,
    nearestSwingDistance,
  };
}

/**
 * Async generator: yields each validated setup the instant it clears the backtest gate.
 */
export async function* scanUniverse(opts: ScanOptions): AsyncGenerator<ScanEvent> {
  const { pairs, mode, volumeMultiplier } = opts;
  const concurrency = Math.min(12, Math.max(1, opts.concurrency ?? DEFAULT_CONCURRENCY));
  const apiCalls = { n: 0 };
  const fetchOhlcv = sharedTfFetcher(opts.fetchOhlcv, apiCalls);
  const queueDiagnosticsAtStart = getOhlcvDiagnostics();
  const phaseTimings = { liveAnalysisMs: 0, deepHistoryMs: 0, backtestMs: 0, backtestCandidates: 0 };
  const metrics: ScanMetrics = {
    startedAt: Date.now(),
    pairsScanned: 0,
    apiCalls: 0,
    errors: 0,
    setupsEmitted: 0,
    timeToFirstSetup: null,
    pairsPerSecond: 0,
    stage1Evaluated: 0,
    stage1Passed: 0,
    pairsFilteredStage1: 0,
    stage1RejectedEvaluated: 0,
    stage1FalseNegatives: 0,
  };

  const queue: ScanEvent[] = [];
  let notify: (() => void) | null = null;
  // Serialize completed-pair progress events and cap reported scan throughput at 2 pairs/s.
  // Matrix analysis remains parallel; this prevents a burst of simultaneous completions.
  let lastPairProgressAt = 0;
  let pairProgressTail: Promise<void> = Promise.resolve();
  const publishPairProgress = async (symbol: string) => {
    let release!: () => void;
    const previous = pairProgressTail;
    pairProgressTail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      const waitMs = Math.max(0, SCAN_PAIR_COMPLETION_GAP_MS - (Date.now() - lastPairProgressAt));
      if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
      lastPairProgressAt = Date.now();
      metrics.pairsScanned++;
      push({ type: "progress", symbol, metrics: snapshot() });
    } finally {
      release();
    }
  };
  const push = (e: ScanEvent) => {
    queue.push(e);
    notify?.();
    notify = null;
  };
  const snapshot = (): ScanMetrics => ({
    ...metrics,
    apiCalls: apiCalls.n,
    pairsPerSecond: metrics.pairsScanned / Math.max(0.001, (Date.now() - metrics.startedAt) / 1000),
  });

  // Publish metrics immediately. The UI previously remained on “Streaming scan…” with
  // no metrics until an entire pair (all four matrices) completed or failed.
  push({ type: "progress", symbol: "Starting scan", metrics: snapshot() });

  const scanPair = async (asset: MarketSymbol) => {
    if (opts.signal?.aborted) return;
    const base = { symbol: asset.symbol, assetType: asset.type, pythSymbol: asset.pythSymbol };
    await Promise.all((ALL_MATRICES as TimeframeMatrix[]).map(async (matrix) => {
      const cacheKey = `${asset.symbol}|${asset.type}|${asset.pythSymbol ?? ""}|${matrix.name}|${mode}`;
      try {
        // Reuse fresh cross-user results in both modes. Shadow metrics therefore describe
        // cache-miss evaluations only; they must not disable the production result cache.
        if (opts.shared) {
          const hit = opts.shared.read
            ? await withTimeout(opts.shared.read(cacheKey), SHARED_CACHE_READ_TIMEOUT_MS, `Shared scan cache read for ${asset.symbol}/${matrix.name}`).catch(() => null)
            : null;
          if (hit) {
            if (hit.found && hit.setup && isValidatedSetup(hit.setup)) {
              metrics.setupsEmitted++;
              if (metrics.timeToFirstSetup == null) metrics.timeToFirstSetup = Date.now() - metrics.startedAt;
              push({ type: "setup", metrics: snapshot(), setup: hit.setup });
            }
            return;
          }
        }
        const parts = { symbol: asset.symbol, matrix: matrix.name, mode };
        const share = (found: boolean, setup?: ValidatedSetup) => {
          if (opts.shared) void opts.shared.write(cacheKey, parts, { found, setup }).catch(() => {});
        };

        const stage1Mode = opts.stage1Mode ?? STAGE1_DEFAULT_MODE;
        let ltf: { candles: Candle[] } | undefined;
        let mtf: { candles: Candle[] } | undefined;
        let htf: { candles: Candle[] };
        let now: number;

        if (stage1Mode === "shadow") {
          // Shadow mode must not add a serial network round-trip. Fetch all three
          // streams concurrently, as the scanner did before Stage 1 was introduced.
          [ltf, mtf, htf] = await Promise.all([
            withRetry(() => fetchOhlcv({ data: { ...base, timeframe: matrix.ltf, limit: historyLimit(matrix.ltf) } })),
            withRetry(() => fetchOhlcv({ data: { ...base, timeframe: matrix.mtf, limit: historyLimit(matrix.mtf) } })),
            withRetry(() => fetchOhlcv({ data: { ...base, timeframe: matrix.htf, limit: historyLimit(matrix.htf) } })),
          ]);
          now = Date.now();
        } else {
          // Filter mode may fetch HTF first because it can safely avoid LTF/MTF
          // requests when the macro screen rejects a candidate.
          htf = await withRetry(() =>
            fetchOhlcv({ data: { ...base, timeframe: matrix.htf, limit: scanHistoryLimit(matrix.htf) } }),
          );
          now = Date.now();
        }

        const h = (closedUpTo(htf.candles, now, matrix.htf) ?? []) as Candle[];
        if (!h.length) { share(false); return; }
        const stage1 = evaluateHTFMacroScreen(h);
        metrics.stage1Evaluated++;
        if (stage1.pass) metrics.stage1Passed++;
        else metrics.pairsFilteredStage1++;

        // Only explicit filter mode may suppress Stage 2. Shadow mode always
        // runs the unchanged Core SMC/backtest pipeline for comparison.
        if (!stage1.pass && stage1Mode === "filter") {
          share(false);
          return;
        }

        if (stage1Mode === "filter") {
          [ltf, mtf] = await Promise.all([
            withRetry(() => fetchOhlcv({ data: { ...base, timeframe: matrix.ltf, limit: scanHistoryLimit(matrix.ltf) } })),
            withRetry(() => fetchOhlcv({ data: { ...base, timeframe: matrix.mtf, limit: scanHistoryLimit(matrix.mtf) } })),
          ]);
        }

        // Filter mode assigns LTF/MTF only after Stage 1 passes.
        if (!ltf || !mtf) { share(false); return; }
        const l = (closedUpTo(ltf.candles, now, matrix.ltf) ?? []) as Candle[];
        if (!l.length) { share(false); return; }
        const m = (closedUpTo(mtf.candles, now, matrix.mtf) ?? []) as Candle[];
        if (!m.length) { share(false); return; }
        // Still-forming LTF bar = Candle 3 live ticks for the SCOB race.
        const rawLast = ltf.candles.at(-1);
        const formingCandle = rawLast && rawLast.ts > (l.at(-1)?.ts ?? Infinity) ? rawLast : undefined;

        const btcRaw = needsBtcFilter(asset.symbol, asset.type) ? await loadBtcCandles(matrix, fetchOhlcv, { micro: scanHistoryLimit(matrix.ltf), inter: scanHistoryLimit(matrix.mtf), macro: scanHistoryLimit(matrix.htf) }).catch(() => undefined) : undefined;
        const btcMacro = btcRaw ? closedUpTo(btcRaw.macro, now, matrix.htf) : undefined;
        const btcInter = btcRaw ? closedUpTo(btcRaw.inter, now, matrix.mtf) : undefined;
        const btcMicro = btcRaw ? closedUpTo(btcRaw.micro, now, matrix.ltf) : undefined;
        const btc = btcMacro?.length && btcMicro?.length
          ? { macro: btcMacro, inter: btcInter ?? [], micro: btcMicro }
          : undefined;
        if (!stage1.pass) metrics.stage1RejectedEvaluated++;
        const analysisStartedAt = Date.now();
        const patternScope: PatternScope = { symbol: asset.symbol, matrix: matrix.name, mode, source: "BACKTEST" };
        const analysis = processSMCStream({
          patternMemory: { scope: patternScope, outcomes: loadPatternOutcomes(patternScope) },
          btc,
          symbol: asset.symbol,
          matrix,
          mode,
          ltfCandles: l,
          mtfCandles: m,
          htfCandles: h,
          volumeMultiplier,
          formingCandle,
          assetType: asset.type,
        });
        phaseTimings.liveAnalysisMs += Date.now() - analysisStartedAt;
        if (!analysis.confluence.triggered) { share(false); return; }

        // Only qualified candidates pay for deep history; backtesting retains full native history.
        const deepHistoryStartedAt = Date.now();
        const [deepLtf, deepMtf, deepHtf] = await Promise.all([
          withRetry(() => fetchOhlcv({ data: { ...base, timeframe: matrix.ltf, limit: historyLimit(matrix.ltf) } })),
          withRetry(() => fetchOhlcv({ data: { ...base, timeframe: matrix.mtf, limit: historyLimit(matrix.mtf) } })),
          withRetry(() => fetchOhlcv({ data: { ...base, timeframe: matrix.htf, limit: historyLimit(matrix.htf) } })),
        ]);
        const deepNow = Date.now();
        const deepL = (closedUpTo(deepLtf.candles, deepNow, matrix.ltf) ?? []) as Candle[];
        const deepM = (closedUpTo(deepMtf.candles, deepNow, matrix.mtf) ?? []) as Candle[];
        const deepH = (closedUpTo(deepHtf.candles, deepNow, matrix.htf) ?? []) as Candle[];
        if (!deepL.length || !deepM.length || !deepH.length) { share(false); return; }
        const deepBtcRaw = needsBtcFilter(asset.symbol, asset.type) ? await loadBtcCandles(matrix, fetchOhlcv).catch(() => undefined) : undefined;
        const deepBtcMacro = deepBtcRaw ? closedUpTo(deepBtcRaw.macro, deepNow, matrix.htf) : undefined;
        const deepBtcInter = deepBtcRaw ? closedUpTo(deepBtcRaw.inter, deepNow, matrix.mtf) : undefined;
        const deepBtcMicro = deepBtcRaw ? closedUpTo(deepBtcRaw.micro, deepNow, matrix.ltf) : undefined;
        const deepBtc = deepBtcMacro?.length && deepBtcMicro?.length
          ? { macro: deepBtcMacro, inter: deepBtcInter ?? [], micro: deepBtcMicro }
          : undefined;
        phaseTimings.deepHistoryMs += Date.now() - deepHistoryStartedAt;
        const backtestStartedAt = Date.now();
        phaseTimings.backtestCandidates++;
        const { runBacktestInWorker } = await import("@/lib/smc/backtest-worker-client");
        const bt = await runBacktestInWorker({ symbol: asset.symbol, matrix, mode, candles: deepL, mtfCandles: deepM, htfCandles: deepH, btc: deepBtc, assetType: asset.type });
        savePatternOutcomes(patternScope, bt.patternMemoryEvidence ?? []);
        phaseTimings.backtestMs += Date.now() - backtestStartedAt;
        const winRate = bt.totalTrades > 0 ? bt.winRate : 0;
        if (winRate < WIN_RATE_MIN) { share(false); return; }

        // A Stage-1 reject that reaches this point is a measured false negative:
        // the existing Core SMC and win-rate gates both accepted the candidate.
        if (!stage1.pass) metrics.stage1FalseNegatives++;

        metrics.setupsEmitted++;
        if (metrics.timeToFirstSetup == null) metrics.timeToFirstSetup = Date.now() - metrics.startedAt;
        const setup: ValidatedSetup = {
          // Mode-scoped: a Strict and a Frequency setup of the same pair/matrix are
          // separate cards — without this the two modes overwrote each other's row,
          // which is why Active Execution ignored the selected mode.
          setupKey: `${asset.symbol}|${matrix.name}|${mode}`,
          symbol: asset.symbol,
          assetType: asset.type,
          pythSymbol: asset.pythSymbol,
          matrix: matrix.name,
          ltf: matrix.ltf,
          mode,
          direction: analysis.direction,
          score: analysis.confluence.total,
          winRate,
          coreSMCValid: analysis.confluence.triggered,
          entry: analysis.entryConservative,
          stopLoss: analysis.stopLoss,
          tp1: analysis.tp1,
          tp2: analysis.tp2,
          rr: analysis.rr.rr,
          at: Date.now(),
          phase: analysis.ltfTrigger === "SCOB" && analysis.scob?.phase === "PRE_ENTRY" ? "PRE_ENTRY" : "CONFIRMED",
        };
        share(true, setup);
        push({ type: "setup", metrics: snapshot(), setup });

      } catch (e) {
        // One failed pair/matrix never aborts the scan.
        metrics.errors++;
        push({ type: "error", symbol: asset.symbol, error: e instanceof Error ? e.message : String(e), metrics: snapshot() });
      }
    }));
    await publishPairProgress(asset.symbol);
  };

  let finished = false;
  void (async () => {
    // Logical batches of 100 — results still stream out mid-batch.
    for (let i = 0; i < pairs.length; i += BATCH_SIZE) {
      if (opts.signal?.aborted) break;
      await pool(pairs.slice(i, i + BATCH_SIZE), concurrency, scanPair);
    }
    finished = true;
    const finalMetrics = snapshot();
    const falseNegativeRate = finalMetrics.stage1RejectedEvaluated > 0
      ? (finalMetrics.stage1FalseNegatives / finalMetrics.stage1RejectedEvaluated) * 100
      : null;
    console.info(
      `[Scanner Stage-1] Screened ${finalMetrics.stage1Evaluated} matrix checks: ${finalMetrics.stage1Passed} passed, ${finalMetrics.pairsFilteredStage1} rejected; ${finalMetrics.stage1RejectedEvaluated} rejected candidates reached Core SMC; ${finalMetrics.stage1FalseNegatives} passed Core SMC + backtest gates; false-negative rate ${falseNegativeRate == null ? "n/a" : `${falseNegativeRate.toFixed(2)}%`}.`,
    );
    const q = getOhlcvDiagnostics();
    const qStarted = q.requestsStarted - queueDiagnosticsAtStart.requestsStarted;
    const qCompleted = q.requestsCompleted - queueDiagnosticsAtStart.requestsCompleted;
    console.info("[Scanner Performance]", {
      mode,
      pairs: finalMetrics.pairsScanned,
      pairsPerSecond: Number(finalMetrics.pairsPerSecond.toFixed(3)),
      apiCalls: finalMetrics.apiCalls,
      queue: {
        requestsStarted: qStarted,
        requestsCompleted: qCompleted,
        failures: q.requestsFailed - queueDiagnosticsAtStart.requestsFailed,
        timeouts: q.timeouts - queueDiagnosticsAtStart.timeouts,
        cacheHits: q.cacheHits - queueDiagnosticsAtStart.cacheHits,
        coalesced: q.coalescedRequests - queueDiagnosticsAtStart.coalescedRequests,
        averageQueueWaitMs: qStarted ? Math.round((q.queueWaitMs - queueDiagnosticsAtStart.queueWaitMs) / qStarted) : 0,
        averageProviderMs: qCompleted ? Math.round((q.providerMs - queueDiagnosticsAtStart.providerMs) / qCompleted) : 0,
        maxQueueDepth: q.maxQueueDepth,
        currentQueueDepth: q.queueDepth,
        currentInFlight: q.inFlight,
      },
      phases: phaseTimings,
      byTimeframe: Object.fromEntries(Object.entries(q.byTimeframe).map(([tf, value]) => { const before = queueDiagnosticsAtStart.byTimeframe[tf] ?? { requests: 0, failures: 0, queueWaitMs: 0, providerMs: 0 }; const requests = value.requests - before.requests; return [tf, { requests, failures: value.failures - before.failures, averageQueueWaitMs: requests ? Math.round((value.queueWaitMs - before.queueWaitMs) / requests) : 0, averageProviderMs: requests ? Math.round((value.providerMs - before.providerMs) / requests) : 0 }]; })),
    });
    push({ type: "done", metrics: finalMetrics });
  })();

  while (!finished || queue.length) {
    if (!queue.length) {
      await new Promise<void>((resolve) => {
        notify = resolve;
        setTimeout(resolve, 250);
      });
      continue;
    }
    yield queue.shift()!;
  }
}
