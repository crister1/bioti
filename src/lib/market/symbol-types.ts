/** Browser-safe symbol universe types shared by the picker and the engine. */
export type MarketAssetType = "crypto" | "forex" | "commodity" | "index" | "stock" | "synthetic";

export interface MarketSymbol {
  /** Display symbol, e.g. "BTC/USDT" or "EUR/USD". */
  symbol: string;
  type: MarketAssetType;
  /** "mexc" | "bitget" | "pyth" | "deriv" — the venue that serves OHLCV for this symbol. */
  venue: string;
  /** Pyth full feed symbol (e.g. "FX.EUR/USD") when venue === "pyth". */
  pythSymbol?: string;
  /** Human description. */
  name?: string;
}

export const ASSET_TABS: { key: MarketAssetType; label: string }[] = [
  { key: "crypto", label: "Crypto" },
  { key: "forex", label: "Forex" },
  { key: "commodity", label: "Comm." },
  { key: "index", label: "Idx." },
  { key: "stock", label: "Stock" },
  { key: "synthetic", label: "Synth." },
];
