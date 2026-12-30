import { getOhlcvClient } from "@/lib/market/ohlcv-browser";
import { historyLimit } from "@/lib/market/history";
import type { MarketSymbol } from "@/lib/market/symbol-types";
import { loadBtcCandles, needsBtcFilter, type BTCCandles } from "./btc-context";
import { closedUpTo } from "./matrix";
import { processSMCStream } from "./pipeline";
import type { AnalysisResult, Candle, Mode, TimeframeMatrix } from "./types";
import { loadPatternOutcomes, type PatternScope } from "./pattern-memory";

const VOLUME_MULTIPLIER_KEY = "bioti:live-volume-multiplier";

export function readSharedVolumeMultiplier(): number {
  if (typeof window === "undefined") return 1;
  const value = Number(window.localStorage.getItem(VOLUME_MULTIPLIER_KEY));
  return Number.isFinite(value) && value >= 0.5 && value <= 3 ? value : 1;
}

export function writeSharedVolumeMultiplier(value: number): void {
  if (typeof window !== "undefined" && Number.isFinite(value)) {
    window.localStorage.setItem(VOLUME_MULTIPLIER_KEY, String(value));
  }
}

export interface LiveMarketSnapshot {
  candles: Candle[];
  mtfCandles: Candle[];
  htfCandles: Candle[];
  btc?: BTCCandles;
  source: string;
  cutoffTs: number;
}

// A short shared cache makes route transitions and simultaneous consumers use the
// same provider response rather than independently sampling slightly different bars.
const snapshotCache = new Map<string, { expiresAt: number; promise: Promise<LiveMarketSnapshot> }>();
const SNAPSHOT_TTL_MS = 20_000;

export function loadSharedLiveSnapshot(asset: MarketSymbol, matrix: TimeframeMatrix): Promise<LiveMarketSnapshot> {
  const key = [asset.symbol, asset.type, asset.pythSymbol ?? "", matrix.name, matrix.ltf, matrix.mtf, matrix.htf].join("|");
  const cached = snapshotCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.promise;

  const promise = (async (): Promise<LiveMarketSnapshot> => {
    const fetchOhlcv = getOhlcvClient;
    const base = { symbol: asset.symbol, assetType: asset.type, pythSymbol: asset.pythSymbol };
    const [ltf, mtf, htf, btc] = await Promise.all([
      fetchOhlcv({ data: { ...base, timeframe: matrix.ltf, limit: historyLimit(matrix.ltf) } }),
      fetchOhlcv({ data: { ...base, timeframe: matrix.mtf, limit: historyLimit(matrix.mtf) } }),
      fetchOhlcv({ data: { ...base, timeframe: matrix.htf, limit: historyLimit(matrix.htf) } }),
      needsBtcFilter(asset.symbol, asset.type)
        ? loadBtcCandles(matrix, fetchOhlcv as never, {}).catch(() => undefined)
        : Promise.resolve(undefined),
    ]);
    return { candles: ltf.candles, mtfCandles: mtf.candles, htfCandles: htf.candles, btc, source: ltf.source, cutoffTs: Date.now() };
  })();

  snapshotCache.set(key, { expiresAt: Date.now() + SNAPSHOT_TTL_MS, promise });
  void promise.catch(() => {
    if (snapshotCache.get(key)?.promise === promise) snapshotCache.delete(key);
  });
  return promise;
}

const resultCache = new WeakMap<LiveMarketSnapshot, Map<string, AnalysisResult>>();

export function buildLiveAnalysis(
  snapshot: LiveMarketSnapshot,
  options: { symbol: string; matrix: TimeframeMatrix; mode: Mode; assetType: string; volumeMultiplier?: number },
): AnalysisResult | null {
  const { symbol, matrix, mode, assetType } = options;
  const volumeMultiplier = options.volumeMultiplier ?? 1;
  const cacheKey = [symbol, matrix.name, mode, assetType, volumeMultiplier].join("|");
  const cached = resultCache.get(snapshot)?.get(cacheKey);
  if (cached) return cached;

  const now = snapshot.cutoffTs;
  const ltfCandles = closedUpTo(snapshot.candles, now, matrix.ltf) ?? [];
  const mtfCandles = closedUpTo(snapshot.mtfCandles, now, matrix.mtf) ?? [];
  const htfCandles = closedUpTo(snapshot.htfCandles, now, matrix.htf) ?? [];
  if (!ltfCandles.length || !mtfCandles.length || !htfCandles.length) return null;
  const btcMacro = snapshot.btc ? closedUpTo(snapshot.btc.macro, now, matrix.htf) : undefined;
  const btcInter = snapshot.btc ? closedUpTo(snapshot.btc.inter, now, matrix.mtf) : undefined;
  const btcMicro = snapshot.btc ? closedUpTo(snapshot.btc.micro, now, matrix.ltf) : undefined;
  const btc = btcMacro?.length && btcMicro?.length
    ? { macro: btcMacro, inter: btcInter ?? [], micro: btcMicro }
    : undefined;
  const patternScope: PatternScope = { symbol, matrix: matrix.name, mode, source: "BACKTEST" };
  const result = processSMCStream({
    patternMemory: { scope: patternScope, outcomes: loadPatternOutcomes(patternScope) },
    btc, symbol, matrix, mode, ltfCandles, mtfCandles, htfCandles, volumeMultiplier, assetType,
  });
  let bySettings = resultCache.get(snapshot);
  if (!bySettings) { bySettings = new Map(); resultCache.set(snapshot, bySettings); }
  bySettings.set(cacheKey, result);
  return result;
}
