import type { Candle, Direction, POI, OrderBlock, FairValueGap } from "./types";
import { bestZone, type SMCZone } from "./zones";

/**
 * Institutional Order Block — sourced from the zones engine: displacement with a body-close
 * BOS/CHoCH, a 3-candle FVG from the expansion leg, and forward wick freshness.
 *
 * A zone remains valid after taps and is invalidated only by a source-timeframe candle close
 * strictly beyond its far boundary (below the full range for bullish, above for bearish).
 */
function zoneFor(candles: Candle[], direction: Direction): SMCZone | null {
  return bestZone(candles, direction);
}

function passesBoundaryInvalidation(candles: Candle[], zone: SMCZone, direction: Direction): boolean {
  for (let j = zone.endIndex + 1; j < candles.length; j++) {
    const c = candles[j];
    if (direction === "LONG" ? c.close < zone.low : c.close > zone.high) return false;
  }
  return true;
}

export function detectOrderBlock(candles: Candle[], direction: Direction): OrderBlock | null {
  const z = zoneFor(candles, direction);
  if (!z || !passesBoundaryInvalidation(candles, z, direction)) return null;
  return { high: z.high, low: z.low, mid: z.mid, direction, ts: z.ts };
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

/**
 * Inducement = the FIRST internal structural pullback pivot (3-bar fractal) printed inside the
 * expansion leg after the displacement candle. LONG → first internal swing low above the OB;
 * SHORT → first internal swing high below the OB.
 */
function internalInducement(candles: Candle[], zone: SMCZone, direction: Direction): number | undefined {
  for (let i = zone.displacementIndex + 1; i < candles.length - 1; i++) {
    const p = candles[i - 1], c = candles[i], n = candles[i + 1];
    if (direction === "LONG") {
      if (c.low < p.low && c.low < n.low && c.low > zone.high) return c.low;
    } else if (c.high > p.high && c.high > n.high && c.high < zone.low) return c.high;
  }
  return undefined;
}

export function buildPOI(candles: Candle[], direction: Direction): POI {
  const label = direction === "LONG" ? "Protected Low" : "Protected High";
  const z = zoneFor(candles, direction);
  if (!z || !passesBoundaryInvalidation(candles, z, direction)) {
    return { ob: { high: 0, low: 0, mid: 0, direction, ts: 0 }, status: "PENDING", label };
  }
  const ob: OrderBlock = { high: z.high, low: z.low, mid: z.mid, direction, ts: z.ts };
  const fvg: FairValueGap = { high: z.fvg.high, low: z.fvg.low, mid: (z.fvg.high + z.fvg.low) / 2, direction, ts: candles[z.fvg.index]?.ts ?? z.ts };
  const inducementPrice = internalInducement(candles, z, direction);
  return { ob, fvg, status: "VALID_PROTECTED", label, inducementPrice };
}
