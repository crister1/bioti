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
  for (const idx of highs) {
    const price = candles[idx].high;
    const swept = candles.slice(idx + 1).some((c) => wickSweeps(price, c.high, "ABOVE"));
    pools.push({ price, side: "BSL", ts: candles[idx].ts, swept });
  }
  for (const idx of lows) {
    const price = candles[idx].low;
    const swept = candles.slice(idx + 1).some((c) => wickSweeps(price, c.low, "BELOW"));
    pools.push({ price, side: "SSL", ts: candles[idx].ts, swept });
  }
  return pools;
}

export function nearestTargetLiquidity(pools: LiquidityPool[], entry: number, direction: Direction) {
  if (direction === "LONG") return pools.filter((p) => p.side === "BSL" && !p.swept && p.price > entry).sort((a, b) => a.price - b.price)[0];
  return pools.filter((p) => p.side === "SSL" && !p.swept && p.price < entry).sort((a, b) => b.price - a.price)[0];
}

export function unsweptPoolsBeyondSL(pools: LiquidityPool[], sl: number, direction: Direction): LiquidityPool[] {
  if (direction === "LONG") return pools.filter((p) => p.side === "SSL" && !p.swept && p.price < sl);
  return pools.filter((p) => p.side === "BSL" && !p.swept && p.price > sl);
}

export function distancePct(from: number, to: number): number {
  if (!from) return 0;
  return Math.abs((to - from) / from) * 100;
}