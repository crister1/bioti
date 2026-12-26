import type { Candle } from "./types";

/**
 * Average True Range over the same trailing TR window as the original implementation.
 * Only the final period true ranges contribute, so scanning and allocating every
 * historical TR on each candle evaluation was redundant O(history) work.
 */
export function atr(candles: Candle[], period = 14): number {
  if (candles.length < period + 1) return 0;
  const trCount = candles.length - 1;
  const rawStart = Math.trunc(-period); // Match Array.slice(-period) integer conversion.
  const start = Number.isNaN(rawStart)
    ? 0
    : rawStart < 0
      ? Math.max(0, trCount + rawStart)
      : Math.min(rawStart, trCount);
  let sum = 0;
  let count = 0;
  for (let trIndex = start; trIndex < trCount; trIndex++) {
    const i = trIndex + 1;
    const c = candles[i];
    const previous = candles[i - 1];
    sum += Math.max(c.high - c.low, Math.abs(c.high - previous.close), Math.abs(c.low - previous.close));
    count++;
  }
  return sum / count;
}

export function slBufferCrypto(atrValue: number): number {
  return atrValue * 1.8;
}
