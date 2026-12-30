/**
 * Shared BTC candle context for the Two-Tier BTC Confluence modifier.
 * One fetch per BTC timeframe every 15s, shared by every altcoin evaluated in this runtime.
 */
import type { Candle, TimeframeMatrix } from "./types";
import { historyLimit } from "@/lib/market/history";

export interface BTCCandles { macro: Candle[]; inter: Candle[]; micro: Candle[] }

type Fetcher = (args: {
  data: { symbol: string; assetType: string; timeframe: string; limit: number };
}) => Promise<{ candles: Candle[] }>;

const TTL = 15_000;
const cache = new Map<string, { at: number; candles: Candle[] }>();
const inflight = new Map<string, Promise<Candle[]>>();

/** BTC itself and non-crypto markets are not filtered by BTC. */
export function needsBtcFilter(symbol: string, assetType?: string): boolean {
  if (assetType && assetType !== "crypto") return false;
  const base = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return !(base.startsWith("BTC") || base.startsWith("XBT") || base.startsWith("WBTC"));
}

async function loadTf(tf: string, limit: number, fetchOhlcv: Fetcher): Promise<Candle[]> {
  const key = `${tf}|${limit}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.candles;
  const p0 = inflight.get(key);
  if (p0) return p0;
  const p = fetchOhlcv({ data: { symbol: "BTC/USDT", assetType: "crypto", timeframe: tf, limit } })
    .then((r) => {
      const candles = r?.candles ?? [];
      if (candles.length) cache.set(key, { at: Date.now(), candles });
      return candles.length ? candles : hit?.candles ?? [];
    })
    .catch(() => hit?.candles ?? [])
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

export async function loadBtcCandles(
  matrix: TimeframeMatrix,
  fetchOhlcv: Fetcher,
  limits: { micro?: number; inter?: number; macro?: number } = {},
): Promise<BTCCandles | undefined> {
  const [micro, inter, macro] = await Promise.all([
    loadTf(matrix.ltf, limits.micro ?? historyLimit(matrix.ltf), fetchOhlcv),
    loadTf(matrix.mtf, limits.inter ?? historyLimit(matrix.mtf), fetchOhlcv),
    loadTf(matrix.htf, limits.macro ?? historyLimit(matrix.htf), fetchOhlcv),
  ]);
  if (!macro.length || !micro.length) return undefined;
  return { macro, inter, micro };
}
