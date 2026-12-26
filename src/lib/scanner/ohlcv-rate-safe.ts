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
// This limits simultaneous history downloads and smooths request bursts.
const MAX_IN_FLIGHT = 3;
const MIN_START_GAP_MS = 175;
/** A provider request must not hold a global queue slot forever. */
export const OHLCV_REQUEST_TIMEOUT_MS = 25_000;
let inFlight = 0;
let lastStartedAt = 0;
let pumpTimer: ReturnType<typeof setTimeout> | null = null;
const queue: Array<{
  run: () => Promise<OhlcvResult>;
  resolve: (value: OhlcvResult) => void;
  reject: (reason: unknown) => void;
}> = [];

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
  inFlight++;
  lastStartedAt = Date.now();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timeout = setTimeout(
      () => reject(new Error(`OHLCV request timed out after ${OHLCV_REQUEST_TIMEOUT_MS}ms`)),
      OHLCV_REQUEST_TIMEOUT_MS,
    );
  });
  void Promise.race([Promise.resolve().then(job.run), deadline])
    .then(job.resolve, job.reject)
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
    queue.push({ run: () => fetcher(args), resolve, reject });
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
      // Refresh insertion order for bounded LRU eviction.
      cache.delete(key);
      cache.set(key, hit);
      return Promise.resolve({ candles: hit.candles });
    }
    if (hit) cache.delete(key);

    const pending = inFlightRequests.get(key);
    if (pending) return pending;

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
