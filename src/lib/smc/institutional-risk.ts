/**
 * Execution-cost model shared by the V2 backtester and analysis adapter.
 * Stop placement and trade authorization are calculated by institutional-engine-v2;
 * this module supplies friction estimates and ATR stop-buffer multiples.
 */

export function estimatedSpread(price: number, symbol?: string, assetType?: string): number {
  const s = (symbol ?? "EURUSD").toUpperCase();
  const t = assetType ?? (/(USDT|USDC|BTC|ETH)/.test(s) ? "crypto" : "forex");
  const bps = t === "crypto" ? 2 : /XAU|XAG|GOLD|SILVER|OIL|WTI|BCO|NATGAS/.test(s) || t === "commodity" ? 2.5 : t === "index" || t === "stock" ? 1.5 : 1;
  return price * bps * 1e-4;
}

/** Flat round-trip transaction fee in fractional terms (4 bps). */
export const ROUND_TRIP_FEE = 0.0004;

/** ATR multiple used for the absolute stop buffer outside the OB / sweep wick. */
export function atrStopMultiple(symbol?: string, assetType?: string): number {
  const s = (symbol ?? "").toUpperCase();
  const t = (assetType ?? "").toLowerCase();
  if (t === "crypto" || /(USDT|USDC|BTC|ETH)/.test(s)) return 1.8;
  if (t === "commodity" || /XAU|XAG|GOLD|SILVER|OIL|WTI|BCO|NATGAS/.test(s)) return 1.0;
  return 0.5;
}

/** Absolute stop buffer = ATR × instrument multiple. Returns 0 when ATR is unavailable. */
export function atrStopBuffer(atrValue: number, symbol?: string, assetType?: string): number {
  if (!(atrValue > 0) || !Number.isFinite(atrValue)) return 0;
  return atrValue * atrStopMultiple(symbol, assetType);
}
