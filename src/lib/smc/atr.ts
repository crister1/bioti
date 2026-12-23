import type { Candle } from "./types";

export function atr(candles: Candle[], period = 14): number {
  if (period <= 0 || candles.length < period + 1) return 0;
  // Only the final period true ranges contribute to this simple ATR. Starting
  // at the first contributing candle avoids allocating and summing the full history.
  const start = candles.length - period;
  let total = 0;
  for (let i = start; i < candles.length; i++) {
    const c = candles[i];
    const p = candles[i - 1];
    total += Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
  }
  return total / period;
}

export function slBufferCrypto(atrValue: number): number {
  return atrValue * 1.8;
}