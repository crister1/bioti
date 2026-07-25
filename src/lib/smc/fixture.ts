import type { Candle } from "./types";

export function generateFixtureCandles(count = 240, seed = 42): Candle[] {
  let x = seed;
  const rand = () => { x = (x * 9301 + 49297) % 233280; return x / 233280; };
  const candles: Candle[] = [];
  let price = 64000;
  const now = Date.now();
  const step = 15 * 60_000;
  for (let i = 0; i < count; i++) {
    const drift = (rand() - 0.52) * 60;
    const open = price;
    const close = price + drift;
    const high = Math.max(open, close) + rand() * 40;
    const low = Math.min(open, close) - rand() * 40;
    const volume = 500 + rand() * 1500;
    candles.push({ ts: now - (count - i) * step, open, high, low, close, volume });
    price = close;
  }
  return candles;
}