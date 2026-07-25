import type { Candle, Direction, POI, OrderBlock, FairValueGap } from "./types";

export function detectOrderBlock(candles: Candle[], direction: Direction): OrderBlock | null {
  for (let i = candles.length - 3; i > 3; i--) {
    const impulse = candles[i + 1];
    const prev = candles[i];
    if (direction === "LONG") {
      if (prev.close < prev.open && impulse.close > impulse.open && impulse.close > prev.high)
        return { high: prev.high, low: prev.low, mid: (prev.high + prev.low) / 2, direction, ts: prev.ts };
    } else {
      if (prev.close > prev.open && impulse.close < impulse.open && impulse.close < prev.low)
        return { high: prev.high, low: prev.low, mid: (prev.high + prev.low) / 2, direction, ts: prev.ts };
    }
  }
  return null;
}

export function detectFVG(candles: Candle[], direction: Direction): FairValueGap | null {
  for (let i = candles.length - 2; i > 2; i--) {
    const a = candles[i - 1];
    const c = candles[i + 1];
    if (direction === "LONG" && c.low > a.high) return { high: c.low, low: a.high, mid: (c.low + a.high) / 2, direction, ts: candles[i].ts };
    if (direction === "SHORT" && c.high < a.low) return { high: a.low, low: c.high, mid: (a.low + c.high) / 2, direction, ts: candles[i].ts };
  }
  return null;
}

export function buildPOI(candles: Candle[], direction: Direction): POI {
  const ob = detectOrderBlock(candles, direction);
  const fvg = detectFVG(candles, direction) ?? undefined;
  if (!ob) return { ob: { high: 0, low: 0, mid: 0, direction, ts: 0 }, status: "PENDING", label: direction === "LONG" ? "Protected Low" : "Protected High" };
  const inducementPrice = direction === "LONG" ? ob.high * 1.001 : ob.low * 0.999;
  return { ob, fvg, status: "VALID_PROTECTED", label: direction === "LONG" ? "Protected Low" : "Protected High", inducementPrice };
}