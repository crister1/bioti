/**
 * Execution-cost model shared by the V2 backtester.
 * Stop placement and trade authorization are calculated by institutional-engine-v2.
 */
export function estimatedSpread(price: number, symbol?: string, assetType?: string): number {
  const s = (symbol ?? "EURUSD").toUpperCase();
  const t = assetType ?? (/(USDT|USDC|BTC|ETH)/.test(s) ? "crypto" : "forex");
  const bps = t === "crypto" ? 2 : /XAU|XAG|GOLD|SILVER|OIL|WTI|BCO|NATGAS/.test(s) || t === "commodity" ? 2.5 : t === "index" || t === "stock" ? 1.5 : 1;
  return price * bps * 1e-4;
}

/** Flat round-trip transaction fee in fractional terms (4 bps). */
export const ROUND_TRIP_FEE = 0.0004;
