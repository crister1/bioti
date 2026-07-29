import type { Candle, Direction, POI, OrderBlock, FairValueGap } from "./types";
import { activeOrderBlocks } from "./orderblocks";

/**
 * Order Block resolution now runs through the strict 6-rule OB engine
 * (sweep → displacement → imbalance → BOS → unmitigated → mean-threshold valid).
 */
export function detectOrderBlock(candles: Candle[], direction: Direction): OrderBlock | null {
  const zones = activeOrderBlocks(candles, direction === "LONG" ? "BULLISH" : "BEARISH");
  if (!zones.length) return null;
  // Prefer an untouched zone; otherwise the most recent still-valid (mitigated) zone.
  const unmitigated = zones.filter((z) => z.status === "ACTIVE");
  const z = (unmitigated.length ? unmitigated : zones).at(-1)!;
  return { high: z.upper, low: z.lower, mid: z.mean, direction, ts: z.ts };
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