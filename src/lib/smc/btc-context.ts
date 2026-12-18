/**
 * Shared BTC candle context for the Two-Tier BTC Confluence modifier.
 * One fetch per BTC timeframe every 15s, shared by every altcoin evaluated in this runtime.
 */
import type { Candle, TimeframeMatrix } from "./types";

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
  const hit = cache.get(tf);
  if (hit && Date.now() - hit.at < TTL && hit.candles.length >= Math.min(limit, 200)) return hit.candles;
  const p0 = inflight.get(tf);
  if (p0) return p0;
  const p = fetchOhlcv({ data: { symbol: "BTC/USDT", assetType: "crypto", timeframe: tf, limit } })
    .then((r) => {
      const candles = r?.candles ?? [];
      if (candles.length) cache.set(tf, { at: Date.now(), candles });
      return candles.length ? candles : hit?.candles ?? [];
    })
    .catch(() => hit?.candles ?? [])
    .finally(() => inflight.delete(tf));
  inflight.set(tf, p);
  return p;
}

export async function loadBtcCandles(
  matrix: TimeframeMatrix,
  fetchOhlcv: Fetcher,
  limits: { micro?: number; inter?: number; macro?: number } = {},
): Promise<BTCCandles | undefined> {
  // Keep provider traffic serialized. This is especially important during
  // an exclusive historical backtest fetch window.
  const micro = await loadTf(matrix.ltf, limits.micro ?? 500, fetchOhlcv);
  const inter = await loadTf(matrix.mtf, limits.inter ?? 300, fetchOhlcv);
  const macro = await loadTf(matrix.htf, limits.macro ?? 300, fetchOhlcv);
  if (macro.length < 30 || micro.length < 30) return undefined;
  return { macro, inter, micro };
}
