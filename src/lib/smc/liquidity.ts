import type { Candle, Direction, LiquidityPool } from "./types";

export function findSwings(candles: Candle[]): { highs: number[]; lows: number[] } {
  const highs: number[] = [];
  const lows: number[] = [];
  for (let i = 2; i < candles.length - 2; i++) {
    const c = candles[i];
    if (c.high > candles[i - 1].high && c.high > candles[i - 2].high && c.high > candles[i + 1].high && c.high > candles[i + 2].high) highs.push(i);
    if (c.low < candles[i - 1].low && c.low < candles[i - 2].low && c.low < candles[i + 1].low && c.low < candles[i + 2].low) lows.push(i);
  }
  return { highs, lows };
}

function pipSize(price: number): number {
  if (!(price > 0) || !Number.isFinite(price)) return 0.0001;
  return Math.pow(10, Math.floor(Math.log10(price)) - 4);
}

function wickSweeps(price: number, wick: number, direction: "ABOVE" | "BELOW"): boolean {
  const tolerance = pipSize(price) * 0.1;
  const epsilon = Number.EPSILON * Math.max(1, Math.abs(price), Math.abs(wick), tolerance) * 4;
  return direction === "ABOVE"
    ? wick - price >= tolerance - epsilon
    : price - wick >= tolerance - epsilon;
}

export function buildLiquidityPools(candles: Candle[]): LiquidityPool[] {
  const { highs, lows } = findSwings(candles);
  const pools: LiquidityPool[] = [];

  // A pool is swept iff ANY later wick crosses its price by the existing pip tolerance.
  // The maximum later high / minimum later low are sufficient statistics for that test.
  // Precomputing suffix extremes avoids allocating and scanning a new slice for every swing.
  const suffixHigh = new Float64Array(candles.length + 1);
  const suffixLow = new Float64Array(candles.length + 1);
  suffixHigh[candles.length] = -Infinity;
  suffixLow[candles.length] = Infinity;
  for (let i = candles.length - 1; i >= 0; i--) {
    suffixHigh[i] = Math.max(candles[i].high, suffixHigh[i + 1]);
    suffixLow[i] = Math.min(candles[i].low, suffixLow[i + 1]);
  }

  for (const idx of highs) {
    const price = candles[idx].high;
    const swept = idx + 1 < candles.length && wickSweeps(price, suffixHigh[idx + 1], "ABOVE");
    pools.push({ price, side: "BSL", ts: candles[idx].ts, swept });
  }
  for (const idx of lows) {
    const price = candles[idx].low;
    const swept = idx + 1 < candles.length && wickSweeps(price, suffixLow[idx + 1], "BELOW");
    pools.push({ price, side: "SSL", ts: candles[idx].ts, swept });
  }
  return pools;
}

export function nearestTargetLiquidity(pools: LiquidityPool[], entry: number, direction: Direction) {
  if (direction === "LONG") return pools.filter((p) => p.side === "BSL" && !p.swept && p.price > entry).sort((a, b) => a.price - b.price)[0];
  return pools.filter((p) => p.side === "SSL" && !p.swept && p.price < entry).sort((a, b) => b.price - a.price)[0];
}

/**
 * Return only the nearest unswept stop-side pool that is beyond BOTH the stop
 * and the active HTF protected level. Pools between the protected level and
 * stop, or unrelated distant pools, are not part of this diagnostic.
 */
export function unsweptPoolsBeyondSL(
  pools: LiquidityPool[],
  sl: number,
  direction: Direction,
  protectedLevel?: number,
): LiquidityPool[] {
  if (!(protectedLevel != null && Number.isFinite(protectedLevel) && protectedLevel > 0) ||
      !(sl > 0) || !Number.isFinite(sl)) return [];
  const candidates = direction === "LONG"
    ? pools.filter((p) => p.side === "SSL" && !p.swept && p.price < sl && p.price < protectedLevel)
      .sort((a, b) => b.price - a.price)
    : pools.filter((p) => p.side === "BSL" && !p.swept && p.price > sl && p.price > protectedLevel)
      .sort((a, b) => a.price - b.price);
  return candidates.length ? [candidates[0]] : [];
}

/** Stop-protection liquidity is deliberately sourced from the matrix HTF only. */
export function unsweptHtfPoolsBeyondSL(
  htfCandles: Candle[],
  sl: number,
  direction: Direction,
  protectedLevel?: number,
): LiquidityPool[] {
  return unsweptPoolsBeyondSL(buildLiquidityPools(htfCandles), sl, direction, protectedLevel);
}

export function distancePct(from: number, to: number): number {
  if (!from) return 0;
  return Math.abs((to - from) / from) * 100;
}