/**
 * Scanner orchestration layer.
 *
 * Streams validated setups as soon as each pair passes validation — it never waits for the
 * batch (or the universe) to finish. Existing engine logic (matrices, modes, backtester,
 * 75-point confluence) is consumed as-is and never modified here.
 */
import { ALL_MATRICES, closedUpTo, loadBtcCandles, needsBtcFilter, processSMCStream, runBacktest, type Candle, type Mode, type TimeframeMatrix } from "@/lib/smc";
import type { MarketSymbol } from "@/lib/market/symbol-types";

export const CONFLUENCE_MIN = 75;
export const WIN_RATE_MIN = 70;
/** Minimum resolved (TP/SL) trades before a win rate is trusted — 1/1 = 100% is not evidence. */
export const MIN_RESOLVED_TRADES = 3;

/**
 * Win rate over trades that actually resolved at TP or SL. Trades still open when the data
 * ends (TIMEOUT) are excluded. Returns null when the sample is too small to trust.
 */
export function resolvedWinRate(bt: { trades: { outcome: "WIN" | "LOSS"; timedOut?: boolean }[] }): number | null {
  const resolved = bt.trades.filter((t) => !t.timedOut);
  if (resolved.length < MIN_RESOLVED_TRADES) return null;
  const wins = resolved.filter((t) => t.outcome === "WIN").length;
  return Math.round((wins / resolved.length) * 1000) / 10;
}
export const BATCH_SIZE = 100;
export const DEFAULT_CONCURRENCY = 12;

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
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  rr: number;
  at: number;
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
  const { pairs, mode, volumeMultiplier, fetchOhlcv } = opts;
  const concurrency = Math.min(20, Math.max(1, opts.concurrency ?? DEFAULT_CONCURRENCY));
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
    pairsPerSecond: metrics.pairsScanned / Math.max(0.001, (Date.now() - metrics.startedAt) / 1000),
  });

  const scanPair = async (asset: MarketSymbol) => {
    if (opts.signal?.aborted) return;
    const base = { symbol: asset.symbol, assetType: asset.type, pythSymbol: asset.pythSymbol };
    for (const matrix of ALL_MATRICES as TimeframeMatrix[]) {
      const cacheKey = `${asset.symbol}|${matrix.name}|${mode}|v${volumeMultiplier}`;
      try {
        // Cross-user distribution: if someone already scanned this pair/matrix recently,
        // reuse their result (setup or "no setup") instead of hitting the APIs again.
        if (opts.shared) {
          const hit = await opts.shared.read(cacheKey).catch(() => null);
          if (hit) {
            if (hit.found && hit.setup) {
              metrics.setupsEmitted++;
              if (metrics.timeToFirstSetup == null) metrics.timeToFirstSetup = Date.now() - metrics.startedAt;
              push({ type: "setup", metrics: snapshot(), setup: hit.setup });
            }
            continue;
          }
        }
        metrics.apiCalls += 3;
        const [ltf, mtf, htf] = await Promise.all([
          withRetry(() => fetchOhlcv({ data: { ...base, timeframe: matrix.ltf, limit: 800 } })),
          withRetry(() => fetchOhlcv({ data: { ...base, timeframe: matrix.mtf, limit: 500 } })),
          withRetry(() => fetchOhlcv({ data: { ...base, timeframe: matrix.htf, limit: 500 } })),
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

        const btc = needsBtcFilter(asset.symbol, asset.type) ? await loadBtcCandles(matrix, fetchOhlcv).catch(() => undefined) : undefined;
        const analysis = processSMCStream({
          btc,
          symbol: asset.symbol,
          matrix,
          mode,
          ltfCandles: l,
          mtfCandles: m,
          htfCandles: h,
          volumeMultiplier,
        });
        if (analysis.confluence.total < CONFLUENCE_MIN) { share(false); continue; }

        if (analysis.direction !== "LONG" && analysis.direction !== "SHORT") { share(false); continue; }
        // Same mode, same matrix, same candles, same volume setting — the existing backtester.
        const bt = runBacktest({ symbol: asset.symbol, matrix, mode, candles: l, mtfCandles: m, htfCandles: h, btc, volumeMultiplier });
        const winRate = resolvedWinRate(bt);
        if (winRate == null || winRate < WIN_RATE_MIN) { share(false); continue; }

        metrics.setupsEmitted++;
        if (metrics.timeToFirstSetup == null) metrics.timeToFirstSetup = Date.now() - metrics.startedAt;
        const setup: ValidatedSetup = {
          setupKey: `${asset.symbol}|${matrix.name}`,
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
