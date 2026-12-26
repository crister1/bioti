import type { Candle } from "@/lib/smc/types";

export type OhlcvRequest = {
  data: {
    symbol: string;
    assetType: string;
    pythSymbol?: string;
    timeframe: string;
    limit: number;
  };
};
export type OhlcvResult = { candles: Candle[] };
export type OhlcvFetcher = (args: OhlcvRequest) => Promise<OhlcvResult>;

const TTL_BY_TIMEFRAME: Record<string, number> = {
  M1: 20_000,
  M5: 20_000,
  M15: 120_000,
  M30: 120_000,
  "1H": 120_000,
  "4H": 600_000,
  "1D": 600_000,
};

/** BTC context deliberately refreshes independently of the general timeframe tier. */
export function getOhlcvCacheTtlMs(args: OhlcvRequest): number {
  const normalized = args.data.symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  // Full-history BTC context is also expensive and changes slowly; live BTC bars stay fresh.
  if (normalized.startsWith("BTC") || normalized.startsWith("XBT") || normalized.startsWith("WBTC")) {
    return args.data.limit > 1_000 ? 300_000 : 15_000;
  }
  // Deep native history is expensive and changes slowly; cache it independently from live bars.
  if (args.data.limit > 1_000) return 300_000;
  return TTL_BY_TIMEFRAME[args.data.timeframe] ?? 20_000;
}

// One process-wide gate covers scanner, monitor and pre-entry polling.
// Seven concurrent requests reduce queue congestion; 150 ms start spacing
// modestly increases throughput while retaining a shared provider request gate.
export const OHLCV_MAX_IN_FLIGHT = 7;
export const OHLCV_MIN_START_GAP_MS = 150;
const MAX_IN_FLIGHT = OHLCV_MAX_IN_FLIGHT;
const MIN_START_GAP_MS = OHLCV_MIN_START_GAP_MS;
/** A provider request must not hold a global queue slot forever. */
export const OHLCV_REQUEST_TIMEOUT_MS = 25_000;
let inFlight = 0;
let lastStartedAt = 0;
let pumpTimer: ReturnType<typeof setTimeout> | null = null;
type QueueJob = {
  run: () => Promise<OhlcvResult>;
  resolve: (value: OhlcvResult) => void;
  reject: (reason: unknown) => void;
  queuedAt: number;
  timeframe: string;
};

type TimeframeDiagnostics = {
  requests: number;
  failures: number;
  queueWaitMs: number;
  providerMs: number;
};

const diagnostics = {
  requestsStarted: 0,
  requestsCompleted: 0,
  requestsFailed: 0,
  retryAttempts: 0,
  failureKinds: { timeout: 0, rateLimit: 0, server: 0, network: 0, client: 0, other: 0 },
  timeouts: 0,
  cacheHits: 0,
  coalescedRequests: 0,
  queueWaitMs: 0,
  maxQueueWaitMs: 0,
  providerMs: 0,
  maxProviderMs: 0,
  maxQueueDepth: 0,
  maxInFlightObserved: 0,
  byTimeframe: {} as Record<string, TimeframeDiagnostics>,
};
const queue: QueueJob[] = [];

/** Count reuse performed by the scanner per-run timeframe cache. */
export function recordScannerCacheHit() { diagnostics.cacheHits++; }

/** Count identical timeframe requests joined while the first request is pending. */
export function recordScannerCoalescedRequest() { diagnostics.coalescedRequests++; }

export function recordOhlcvRetry() { diagnostics.retryAttempts++; }

function classifyOhlcvFailure(error: unknown): keyof typeof diagnostics.failureKinds {
  const message = error instanceof Error ? error.message : String(error);
  if (/timed out|timeout|abort|aborted/i.test(message)) return "timeout";
  if (/(?:^|\\D)429(?:\\D|$)|rate.?limit/i.test(message)) return "rateLimit";
  if (/(?:^|\\D)5\\d\\d(?:\\D|$)/.test(message)) return "server";
  const code = error instanceof Error ? (error as Error & { code?: string }).code ?? "" : "";
  if (error instanceof TypeError || /ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENETUNREACH|ETIMEDOUT/i.test(code)) return "network";
  if (/(?:^|\\D)4\\d\\d(?:\\D|$)/.test(message)) return "client";
  return "other";
}

/** Read-only cumulative queue/cache/provider timings for scanner profiling. */
export function getOhlcvDiagnostics() {
  return {
    ...diagnostics,
    failureKinds: { ...diagnostics.failureKinds },
    byTimeframe: Object.fromEntries(
      Object.entries(diagnostics.byTimeframe).map(([tf, value]) => [tf, { ...value }]),
    ),
    queueDepth: queue.length,
    inFlight,
  };
}

function timeframeStats(tf: string): TimeframeDiagnostics {
  return diagnostics.byTimeframe[tf] ??= { requests: 0, failures: 0, queueWaitMs: 0, providerMs: 0 };
}

function pumpQueue() {
  if (pumpTimer) {
    clearTimeout(pumpTimer);
    pumpTimer = null;
  }
  if (inFlight >= MAX_IN_FLIGHT || queue.length === 0) return;

  const wait = Math.max(0, MIN_START_GAP_MS - (Date.now() - lastStartedAt));
  if (wait > 0) {
    pumpTimer = setTimeout(pumpQueue, wait);
    return;
  }

  const job = queue.shift()!;
  const startedAt = Date.now();
  const queueWait = startedAt - job.queuedAt;
  diagnostics.queueWaitMs += queueWait;
  diagnostics.maxQueueWaitMs = Math.max(diagnostics.maxQueueWaitMs, queueWait);
  timeframeStats(job.timeframe).queueWaitMs += queueWait;
  diagnostics.requestsStarted++;
  timeframeStats(job.timeframe).requests++;
  inFlight++;
  diagnostics.maxInFlightObserved = Math.max(diagnostics.maxInFlightObserved, inFlight);
  lastStartedAt = startedAt;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timeout = setTimeout(
      () => reject(new Error(`OHLCV request timed out after ${OHLCV_REQUEST_TIMEOUT_MS}ms`)),
      OHLCV_REQUEST_TIMEOUT_MS,
    );
  });
  const providerStartedAt = Date.now();
  void Promise.race([Promise.resolve().then(job.run), deadline])
    .then((result) => {
      const elapsed = Date.now() - providerStartedAt;
      diagnostics.providerMs += elapsed;
      diagnostics.maxProviderMs = Math.max(diagnostics.maxProviderMs, elapsed);
      timeframeStats(job.timeframe).providerMs += elapsed;
      diagnostics.requestsCompleted++;
      job.resolve(result);
    }, (error) => {
      diagnostics.requestsFailed++;
      diagnostics.failureKinds[classifyOhlcvFailure(error)]++;
      timeframeStats(job.timeframe).failures++;
      if (error instanceof Error && /OHLCV request timed out/i.test(error.message)) diagnostics.timeouts++;
      job.reject(error);
    })
    .finally(() => {
      if (timeout) clearTimeout(timeout);
      inFlight--;
      pumpQueue();
    });
  // Start another request only after the configured spacing, while respecting the cap.
  if (queue.length > 0 && inFlight < MAX_IN_FLIGHT) {
    pumpTimer = setTimeout(pumpQueue, MIN_START_GAP_MS);
  }
}

function schedule(fetcher: OhlcvFetcher, args: OhlcvRequest): Promise<OhlcvResult> {
  return new Promise((resolve, reject) => {
    queue.push({ run: () => fetcher(args), resolve, reject, queuedAt: Date.now(), timeframe: args.data.timeframe });
    diagnostics.maxQueueDepth = Math.max(diagnostics.maxQueueDepth, queue.length);
    pumpQueue();
  });
}

type CacheEntry = { expiresAt: number; candles: Candle[] };
const cache = new Map<string, CacheEntry>();
const inFlightRequests = new Map<string, Promise<OhlcvResult>>();
const MAX_CACHE_ENTRIES = 64;

function requestKey(args: OhlcvRequest): string {
  const d = args.data;
  return [d.symbol, d.assetType, d.pythSymbol ?? "", d.timeframe, d.limit].join("|");
}

/**
 * Shared process-local OHLCV cache and request gate.
 * It never truncates or synthesizes candles: cache identity includes the exact requested
 * provider identity, timeframe and history limit.
 */
export function createRateSafeOhlcvFetcher(fetcher: OhlcvFetcher): OhlcvFetcher {
  return (args) => {
    const key = requestKey(args);
    const now = Date.now();
    const hit = cache.get(key);
    if (hit && hit.expiresAt > now) {
      diagnostics.cacheHits++;
      // Refresh insertion order for bounded LRU eviction.
      cache.delete(key);
      cache.set(key, hit);
      return Promise.resolve({ candles: hit.candles });
    }
    if (hit) cache.delete(key);

    const pending = inFlightRequests.get(key);
    if (pending) { diagnostics.coalescedRequests++; return pending; }

    const request = schedule(fetcher, args)
      .then((result) => {
        const ttl = getOhlcvCacheTtlMs(args);
        cache.set(key, { expiresAt: Date.now() + ttl, candles: result.candles });
        while (cache.size > MAX_CACHE_ENTRIES) {
          const oldest = cache.keys().next().value;
          if (oldest == null) break;
          cache.delete(oldest);
        }
        return result;
      })
      .finally(() => inFlightRequests.delete(key));

    inFlightRequests.set(key, request);
    return request;
  };
}
