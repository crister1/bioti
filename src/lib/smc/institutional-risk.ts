/**
 * Shared execution-cost utilities used by the active V2 backtester.
 * Trade selection and authorization remain owned by institutional-engine-v2.
 */
import type { Candle, Direction, Timeframe, TimeframeMatrix } from "./types";
import { atr } from "./atr";

/** Estimated bid/ask spread when no live quote is available (fraction of price). */
export function estimatedSpread(price: number, symbol?: string, assetType?: string): number {
  const s = (symbol ?? "EURUSD").toUpperCase();
  const t = assetType ?? (/(USDT|USDC|BTC|ETH)/.test(s) ? "crypto" : "forex");
  const bps = t === "crypto" ? 2 : /XAU|XAG|GOLD|SILVER|OIL|WTI|BCO|NATGAS/.test(s) || t === "commodity" ? 2.5 : t === "index" || t === "stock" ? 1.5 : 1;
  return price * bps * 1e-4;
}

/** Existing spread buffer rule: 1.5× spread. */
export const spreadBuffer = (spread: number) => spread * 1.5;

/**
 * Route 1 (A/B): 2.5 × ATR(LTF). Route 2 (C/D): 2.3 × ATR(LTF). Plus the spread buffer.
 */
export function riskBuffer(matrix: TimeframeMatrix, ltf: Candle[], mtf: Candle[], spread: number): { atrBuffer: number; atrReference: number; atrTimeframe: Timeframe; total: number; route: 1 | 2 } {
  if (!Number.isFinite(spread) || spread < 0) {
    throw new Error("Cannot construct structural stop: spread must be finite and non-negative");
  }
  const route1 = matrix.name === "A" || matrix.name === "B";
  // Both matrix routes use the native LTF ATR for stop-loss distance.
  const atrReference = atr(ltf, 14);
  const atrTimeframe = matrix.ltf;
  if (!(atrReference > 0) || !Number.isFinite(atrReference)) {
    throw new Error("Cannot construct structural stop: no valid positive ATR on the routed or fallback timeframe");
  }
  const atrBuffer = (route1 ? 2.5 : 2.3) * atrReference;
  const total = atrBuffer + spreadBuffer(spread);
  if (!(total > 0) || !Number.isFinite(total)) {
    throw new Error("Cannot construct structural stop: calculated risk buffer is invalid");
  }
  return { atrBuffer, atrReference, atrTimeframe, total, route: route1 ? 1 : 2 };
}

/** Push a stop anchor beyond the active protected swing when that swing is more extreme. */
export function constrainStopAnchorToProtectedLevel(direction: Direction, anchor: number, protectedLevel?: number): number {
  if (!Number.isFinite(anchor) || !(protectedLevel != null && protectedLevel > 0 && Number.isFinite(protectedLevel))) {
    return anchor;
  }
  return direction === "LONG" ? Math.min(anchor, protectedLevel) : Math.max(anchor, protectedLevel);
}

/** Null means no usable protected swing was supplied; otherwise validate strict structural invalidation. */
export function isStopBeyondProtectedLevel(direction: Direction, stop: number, protectedLevel?: number): boolean | null {
  if (!(protectedLevel != null && protectedLevel > 0 && Number.isFinite(protectedLevel))) return null;
  if (!Number.isFinite(stop)) return false;
  return direction === "LONG" ? stop < protectedLevel : stop > protectedLevel;
}

/** Flat round-trip transaction fee in fractional terms (4 bps). */
export const ROUND_TRIP_FEE = 0.0004;
