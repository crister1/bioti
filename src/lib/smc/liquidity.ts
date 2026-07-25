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

export function buildLiquidityPools(candles: Candle[]): LiquidityPool[] {
  const { highs, lows } = findSwings(candles);
  const currentClose = candles.at(-1)?.close ?? 0;
  const pools: LiquidityPool[] = [];
  for (const idx of highs) pools.push({ price: candles[idx].high, side: "BSL", ts: candles[idx].ts, swept: currentClose > candles[idx].high });
  for (const idx of lows) pools.push({ price: candles[idx].low, side: "SSL", ts: candles[idx].ts, swept: currentClose < candles[idx].low });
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