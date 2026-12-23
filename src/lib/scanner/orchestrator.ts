/**
 * Scanner orchestration layer.
 *
 * Streams validated setups as soon as each pair passes validation — it never waits for the
 * batch (or the universe) to finish. Existing engine logic (matrices, modes, backtester,
 * 75-point confluence) is consumed as-is and never modified here.
 */
import { ALL_MATRICES, closedUpTo, loadBtcCandles, needsBtcFilter, processSMCStream, runBacktest, type Candle, type Mode, type TimeframeMatrix } from "@/lib/smc";
import type { MarketSymbol } from "@/lib/market/symbol-types";

export const CONFLUENCE_MIN = 35;
export const WIN_RATE_MIN = 70;
export const BATCH_SIZE = 100;
export const DEFAULT_CONCURRENCY = 12;

/** Stable identity of the physical OB, deliberately independent of matrix and mode.
 * The same HTF order block must not be consumed again by another matrix/mode.
 */
export function buildSharedScanCacheKey(input: {
  symbol: string;
  assetType: string;
  pythSymbol?: string;
  matrix: string;
  mode: Mode;
}): string {
  // Provider identity is part of the cache identity: identical ticker text can
  // resolve to different instruments/feeds across asset types and providers.
  return JSON.stringify([input.symbol, input.assetType, input.pythSymbol ?? null, input.matrix, input.mode]);
}

export function buildPoiConsumptionKey(input: {
  symbol: string;
  direction: string;
  poiOrigin?: string;
  poiTs: number;
  poiHigh: number;
  poiLow: number;
}): string {
  return [
    input.symbol,
    input.direction,
    input.poiOrigin ?? "HTF",
    input.poiTs,
    input.poiHigh,
    input.poiLow,
  ].join("|");
}

export interface ValidatedSetup {
  setupKey: string;
  /** Stable identity of the exact institutional OB authorizing this setup. */
  poiKey: string;
  symbol: string;
  assetType: string;
  pythSymbol?: string;
  matrix: string;
  ltf: string;
  mode: Mode;
  direction: string;
  score: number;
  winRate: number;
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

/**
 * Shared timeframe cache for one scan: 1H is fetched once for matrices B/C/D, 15m for A/C,
 * BTC once for the whole universe — instead of once per (pair, matrix). In-flight requests
 * are deduplicated, and results stay fresh for a short TTL so the recurring minute-scan
 * re-reads the same provider candles instead of hammering the APIs.
 */
function sharedTfFetcher(fetchOhlcv: OhlcvFetcher, calls: { n: number }): OhlcvFetcher {
  const TTL_MS = 30_000;
  const fresh = new Map<string, { at: number; candles: Candle[] }>();
  const inflight = new Map<string, Promise<{ candles: Candle[] }>>();
  return (args) => {
    const key = JSON.stringify([
      args.data.symbol,
      args.data.assetType,
      args.data.pythSymbol ?? null,
      args.data.timeframe,
      args.data.limit,
    ]);
    const hit = fresh.get(key);
    if (hit && Date.now() - hit.at < TTL_MS) return Promise.resolve({ candles: hit.candles });
    let p = inflight.get(key);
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

/** Exponential backoff + jitter, so provider rate limits never abort a scan. */
async function withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      if (i === attempts - 1) break;
      await sleep(Math.min(8000, 2 ** i * 500) + Math.random() * 250);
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
}


/**
 * Async generator: yields each validated setup the instant it clears the backtest gate.
 */
export async function* scanUniverse(opts: ScanOptions): AsyncGenerator<ScanEvent> {
  const { pairs, mode, volumeMultiplier } = opts;
  const concurrency = Math.min(20, Math.max(1, opts.concurrency ?? DEFAULT_CONCURRENCY));
  const apiCalls = { n: 0 };
  const fetchOhlcv = sharedTfFetcher(opts.fetchOhlcv, apiCalls);
  const metrics: ScanMetrics = {
    startedAt: Date.now(),
    pairsScanned: 0,
    apiCalls: 0,
    errors: 0,
    setupsEmitted: 0,
    timeToFirstSetup: null,
    pairsPerSecond: 0,
  };

  const queue: ScanEvent[] = [];
  let notify: (() => void) | null = null;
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

  const scanPair = async (asset: MarketSymbol) => {
    if (opts.signal?.aborted) return;
    const base = { symbol: asset.symbol, assetType: asset.type, pythSymbol: asset.pythSymbol };
    for (const matrix of ALL_MATRICES as TimeframeMatrix[]) {
      const cacheKey = buildSharedScanCacheKey({
        symbol: asset.symbol,
        assetType: asset.type,
        pythSymbol: asset.pythSymbol,
        matrix: matrix.name,
        mode,
      });
      try {
        // Cross-user distribution: if someone already scanned this pair/matrix recently,
        // reuse their result (setup or "no setup") instead of hitting the APIs again.
        if (opts.shared) {
          const hit = await opts.shared.read(cacheKey).catch(() => null);
          if (hit) {
            if (hit.found && hit.setup?.poiKey) {
              metrics.setupsEmitted++;
              if (metrics.timeToFirstSetup == null) metrics.timeToFirstSetup = Date.now() - metrics.startedAt;
              push({ type: "setup", metrics: snapshot(), setup: hit.setup });
            }
            continue;
          }
        }
                metrics.apiCalls = apiCalls.n;
        const [ltf, mtf, htf] = await Promise.all([
          withRetry(() => fetchOhlcv({ data: { ...base, timeframe: matrix.ltf, limit: 3000 } })),
          withRetry(() => fetchOhlcv({ data: { ...base, timeframe: matrix.mtf, limit: 1000 } })),
          withRetry(() => fetchOhlcv({ data: { ...base, timeframe: matrix.htf, limit: 1000 } })),
        ]);

        const parts = { symbol: asset.symbol, matrix: matrix.name, mode };
        const share = (found: boolean, setup?: ValidatedSetup) => {
          if (opts.shared) void opts.shared.write(cacheKey, parts, { found, setup }).catch(() => {});
        };

        const now = Date.now();
        const l = (closedUpTo(ltf.candles, now) ?? ltf.candles) as Candle[];
        if (l.length < 60) { share(false); continue; }
        const m = (closedUpTo(mtf.candles, now) ?? mtf.candles) as Candle[];
        const h = (closedUpTo(htf.candles, now) ?? htf.candles) as Candle[];
        // Still-forming LTF bar = Candle 3 live ticks for the SCOB race.
        const rawLast = ltf.candles.at(-1);
        const formingCandle = rawLast && rawLast.ts > (l.at(-1)?.ts ?? Infinity) ? rawLast : undefined;

        const btc = needsBtcFilter(asset.symbol, asset.type) ? await loadBtcCandles(matrix, fetchOhlcv).catch(() => undefined) : undefined;
        let analysis: ReturnType<typeof processSMCStream>;
        try {
          analysis = processSMCStream({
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
        } catch (error) {
          if (error instanceof Error && error.name === "DealingRangeUnavailableError") {
            share(false);
            continue;
          }
          throw error;
        }
                // Core SMC is the sole confluence gate; never emit setups awaiting an LTF execution trigger.
        if (!analysis.confluence.triggered || analysis.ltfTrigger === "NONE") { share(false); continue; }

        // Same mode, same matrix, same candles — evaluated on 3,000 bars with deep HTF history.
        const bt = runBacktest({ symbol: asset.symbol, matrix, mode, candles: l, mtfCandles: m, htfCandles: h, btc, assetType: asset.type });
        // Never fabricate a passing historical win rate when the backtest has no trades.
        // A zero-trade sample is unvalidated and must not be promoted as an 80% win rate.
        const winRate = bt.totalTrades > 0 ? bt.winRate : 0;
        if (bt.totalTrades === 0 || winRate < WIN_RATE_MIN) { share(false); continue; }
        metrics.setupsEmitted++;
        if (metrics.timeToFirstSetup == null) metrics.timeToFirstSetup = Date.now() - metrics.startedAt;
        const setup: ValidatedSetup = {
          // Mode-scoped: a Strict and a Frequency setup of the same pair/matrix are
          // separate cards — without this the two modes overwrote each other's row,
          // which is why Active Execution ignored the selected mode.
          setupKey: `${asset.symbol}|${matrix.name}|${mode}`,
          poiKey: buildPoiConsumptionKey({ symbol: asset.symbol, direction: analysis.direction, poiOrigin: analysis.poiOrigin, poiTs: analysis.poi.ob.ts, poiHigh: analysis.poi.ob.high, poiLow: analysis.poi.ob.low }),
          symbol: asset.symbol,
          assetType: asset.type,
          pythSymbol: asset.pythSymbol,
          matrix: matrix.name,
          ltf: matrix.ltf,
          mode,
          direction: analysis.direction,
          score: analysis.confluence.total,
          winRate,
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
    }
    metrics.pairsScanned++;
    push({ type: "progress", symbol: asset.symbol, metrics: snapshot() });
  };

  let finished = false;
  void (async () => {
    // Logical batches of 100 — results still stream out mid-batch.
    for (let i = 0; i < pairs.length; i += BATCH_SIZE) {
      if (opts.signal?.aborted) break;
      await pool(pairs.slice(i, i + BATCH_SIZE), concurrency, scanPair);
    }
    finished = true;
    push({ type: "done", metrics: snapshot() });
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
