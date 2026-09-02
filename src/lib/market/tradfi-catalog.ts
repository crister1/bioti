/**
 * TradFi symbol catalog for the streaming providers (Bitget, Bybit, WEEX, XBTFX).
 *
 * Each entry keeps the provider's *literal* native symbol syntax so stream
 * subscriptions never guess. Crypto is intentionally absent — this catalog is
 * FOREX / COMMODITIES / INDICES / STOCKS only.
 */

export type StreamProvider = "bybit" | "bitget" | "weex" | "xbtfx";
export type StreamCategory = "FOREX" | "COMMODITIES" | "INDICES" | "STOCKS";

export interface TradfiAsset {
  /** Display symbol used across the app (e.g. "EUR/USD"). */
  display: string;
  category: StreamCategory;
  name?: string;
  /** Provider -> native symbol string. */
  native: Partial<Record<StreamProvider, string>>;
}

export const TRADFI_CATALOG: TradfiAsset[] = [
  // ---------------- FOREX ----------------
  { display: "EUR/USD", category: "FOREX", name: "Euro / US Dollar", native: { bybit: "EURUSDT", bitget: "EURUSDT", weex: "EURUSDT", xbtfx: "EURUSD" } },
  { display: "GBP/USD", category: "FOREX", name: "British Pound / US Dollar", native: { bybit: "GBPUSDT", bitget: "GBPUSDT", weex: "GBPUSDT", xbtfx: "GBPUSD" } },
  { display: "AUD/USD", category: "FOREX", name: "Australian Dollar / US Dollar", native: { bybit: "AUDUSDT", bitget: "AUDUSDT", weex: "AUDUSDT", xbtfx: "AUDUSD" } },
  { display: "NZD/USD", category: "FOREX", name: "New Zealand Dollar / US Dollar", native: { bybit: "NZDUSDT", xbtfx: "NZDUSD" } },
  { display: "USD/JPY", category: "FOREX", name: "US Dollar / Japanese Yen", native: { bybit: "USDJPYUSDT", bitget: "USDJPYUSDT", weex: "USDJPYUSDT", xbtfx: "USDJPY" } },
  { display: "USD/CHF", category: "FOREX", name: "US Dollar / Swiss Franc", native: { bybit: "USDCHFUSDT", xbtfx: "USDCHF" } },
  { display: "USD/CAD", category: "FOREX", name: "US Dollar / Canadian Dollar", native: { bybit: "USDCADUSDT", xbtfx: "USDCAD" } },
  { display: "EUR/GBP", category: "FOREX", name: "Euro / British Pound", native: { xbtfx: "EURGBP" } },
  { display: "EUR/JPY", category: "FOREX", name: "Euro / Japanese Yen", native: { xbtfx: "EURJPY" } },
  { display: "GBP/JPY", category: "FOREX", name: "British Pound / Japanese Yen", native: { xbtfx: "GBPJPY" } },

  // ---------------- COMMODITIES ----------------
  { display: "XAU/USD", category: "COMMODITIES", name: "Gold", native: { bybit: "XAUUSDT", bitget: "GOLDUSDT", weex: "GOLDUSDT", xbtfx: "XAUUSD" } },
  { display: "XAG/USD", category: "COMMODITIES", name: "Silver", native: { bybit: "XAGUSDT", bitget: "SILVERUSDT", weex: "SILVERUSDT", xbtfx: "XAGUSD" } },
  { display: "WTI/USD", category: "COMMODITIES", name: "WTI Crude Oil", native: { bybit: "WTIUSDT", bitget: "CRUDEUSDT", weex: "OILUSDT", xbtfx: "WTIUSD" } },
  { display: "BRN/USD", category: "COMMODITIES", name: "Brent Crude Oil", native: { xbtfx: "BRNUSD" } },
  { display: "XPT/USD", category: "COMMODITIES", name: "Platinum", native: { xbtfx: "XPTUSD" } },
  { display: "NGAS/USD", category: "COMMODITIES", name: "Natural Gas", native: { xbtfx: "NGASUSD" } },

  // ---------------- INDICES ----------------
  { display: "SPX500", category: "INDICES", name: "S&P 500", native: { bybit: "SPX500USDT", bitget: "SP500USDT", weex: "SPX500USDT", xbtfx: "SPX500" } },
  { display: "NAS100", category: "INDICES", name: "Nasdaq 100", native: { bybit: "NDXUSDT", bitget: "NASDAQUSDT", weex: "NAS100USDT", xbtfx: "NAS100" } },
  { display: "US30", category: "INDICES", name: "Dow Jones 30", native: { bybit: "DJIUSDT", bitget: "DJ30USDT", weex: "DJ30USDT", xbtfx: "US30" } },
  { display: "GER40", category: "INDICES", name: "DAX 40", native: { xbtfx: "GER40" } },
  { display: "UK100", category: "INDICES", name: "FTSE 100", native: { xbtfx: "UK100" } },
  { display: "JP225", category: "INDICES", name: "Nikkei 225", native: { xbtfx: "JP225" } },

  // ---------------- STOCKS ----------------
  { display: "AAPL", category: "STOCKS", name: "Apple Inc.", native: { bybit: "AAPLUSDT", bitget: "AAPLUSDT", weex: "AAPLUSDT", xbtfx: "AAPL.US" } },
  { display: "TSLA", category: "STOCKS", name: "Tesla Inc.", native: { bybit: "TSLAUSDT", bitget: "TSLAUSDT", weex: "TSLAUSDT", xbtfx: "TSLA.US" } },
  { display: "NVDA", category: "STOCKS", name: "NVIDIA Corp.", native: { bybit: "NVDAUSDT", bitget: "NVDAUSDT", weex: "NVDAUSDT", xbtfx: "NVDA.US" } },
  { display: "AMZN", category: "STOCKS", name: "Amazon.com Inc.", native: { bybit: "AMZNUSDT", bitget: "AMZNUSDT", xbtfx: "AMZN.US" } },
  { display: "MSFT", category: "STOCKS", name: "Microsoft Corp.", native: { bybit: "MSFTUSDT", xbtfx: "MSFT.US" } },
  { display: "META", category: "STOCKS", name: "Meta Platforms", native: { bybit: "METAUSDT", xbtfx: "META.US" } },
  { display: "GOOGL", category: "STOCKS", name: "Alphabet Inc.", native: { bybit: "GOOGLUSDT", xbtfx: "GOOGL.US" } },
  { display: "COIN", category: "STOCKS", name: "Coinbase Global", native: { bybit: "COINUSDT", xbtfx: "COIN.US" } },
];

/** Crypto bases that must never enter the tradfi stream pipeline. */
const CRYPTO_BLOCKLIST = [
  "BTC", "XBT", "ETH", "SOL", "BNB", "XRP", "DOGE", "ADA", "AVAX", "LINK", "TON",
  "TRX", "DOT", "MATIC", "LTC", "SUI", "PEPE", "SHIB", "ARB", "OP", "APT", "NEAR", "ATOM", "BCH", "ETC", "FIL", "USDC",
];

/** True when a raw provider token string is a traditional crypto pair. */
export function isCryptoSymbol(raw: string): boolean {
  const s = raw.toUpperCase().replace(/[-_/]/g, "");
  return CRYPTO_BLOCKLIST.some((c) => s.startsWith(c));
}

/** display symbol lookup by provider native symbol. */
export function buildNativeIndex(provider: StreamProvider): Map<string, TradfiAsset> {
  const m = new Map<string, TradfiAsset>();
  for (const a of TRADFI_CATALOG) {
    const n = a.native[provider];
    if (n && !isCryptoSymbol(n)) m.set(n.toUpperCase(), a);
  }
  return m;
}

export function nativeSymbols(provider: StreamProvider): string[] {
  return [...buildNativeIndex(provider).keys()];
}
