/**
 * Shared BTC candle context for the Two-Tier BTC Confluence modifier.
 * One fetch per BTC timeframe every 15s, shared by every altcoin evaluated in this runtime.
 */
import type { Candle, TimeframeMatrix } from "./types";

export interface BTCCandles {
  macro: Candle[];
  inter: Candle[];
  micro: Candle[];
  /** Provider shared by all three BTC timeframe streams. */
  source: string;
}

type BtcTimeframeCandles = { candles: Candle[]; source: string };
type Fetcher = (args: {
  data: { symbol: string; assetType: string; timeframe: string; limit: number };
}) => Promise<{ candles: Candle[]; source: string }>;

const TTL = 15_000;
const cache = new Map<string, { at: number; candles: Candle[]; source: string }>();
const inflight = new Map<string, Promise<BtcTimeframeCandles>>();

/** BTC itself and non-crypto markets are not filtered by BTC. */
export function needsBtcFilter(symbol: string, assetType?: string): boolean {
  if (assetType && assetType !== "crypto") return false;
  const base = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return !(base.startsWith("BTC") || base.startsWith("XBT") || base.startsWith("WBTC"));
}

/** Reject absent or mixed provider identities rather than combining unlike BTC feeds. */
export function validateBtcProviderSources(
  streams: Array<{ timeframe: string; source: string; candleCount: number }>,
): { valid: boolean; source: string | null; diagnostics: string[] } {
  const diagnostics = streams.map((stream) =>
    `${stream.timeframe} ${stream.source || "none"}: ${stream.candleCount}`,
  );
  if (
    streams.length !== 3 ||
    streams.some((stream) =>
      !stream.source || stream.source === "none" || stream.candleCount < 30,
    )
  ) {
    return { valid: false, source: null, diagnostics };
  }
  const sources = new Set(streams.map((stream) => stream.source));
  if (sources.size !== 1) return { valid: false, source: null, diagnostics };
  return { valid: true, source: streams[0].source, diagnostics };
}

async function loadTf(tf: string, limit: number, fetchOhlcv: Fetcher): Promise<BtcTimeframeCandles> {
  const hit = cache.get(tf);
  if (hit && Date.now() - hit.at < TTL && hit.candles.length >= limit) {
    return { candles: hit.candles, source: hit.source };
  }
  const p0 = inflight.get(tf);
  if (p0) return p0;
  const p = fetchOhlcv({ data: { symbol: "BTC/USDT", assetType: "crypto", timeframe: tf, limit } })
    .then((r) => {
      const candles = r?.candles ?? [];
      const source = r?.source ?? "none";
      if (candles.length && source !== "none") cache.set(tf, { at: Date.now(), candles, source });
      return candles.length && source !== "none"
        ? { candles, source }
        : hit ? { candles: hit.candles, source: hit.source } : { candles: [], source: "none" };
    })
    .catch(() => hit
      ? { candles: hit.candles, source: hit.source }
      : { candles: [], source: "none" })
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
  const validation = validateBtcProviderSources([
    { timeframe: matrix.ltf, source: micro.source, candleCount: micro.candles.length },
    { timeframe: matrix.mtf, source: inter.source, candleCount: inter.candles.length },
    { timeframe: matrix.htf, source: macro.source, candleCount: macro.candles.length },
  ]);
  if (!validation.valid || !validation.source) return undefined;
  return { macro: macro.candles, inter: inter.candles, micro: micro.candles, source: validation.source };
}
