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
  { display: "EUR/CHF", category: "FOREX", name: "Euro / Swiss Franc", native: { xbtfx: "EURCHF" } },
  { display: "EUR/AUD", category: "FOREX", name: "Euro / Australian Dollar", native: { xbtfx: "EURAUD" } },
  { display: "EUR/CAD", category: "FOREX", name: "Euro / Canadian Dollar", native: { xbtfx: "EURCAD" } },
  { display: "EUR/NZD", category: "FOREX", name: "Euro / New Zealand Dollar", native: { xbtfx: "EURNZD" } },
  { display: "GBP/CHF", category: "FOREX", name: "British Pound / Swiss Franc", native: { xbtfx: "GBPCHF" } },
  { display: "GBP/AUD", category: "FOREX", name: "British Pound / Australian Dollar", native: { xbtfx: "GBPAUD" } },
  { display: "GBP/CAD", category: "FOREX", name: "British Pound / Canadian Dollar", native: { xbtfx: "GBPCAD" } },
  { display: "GBP/NZD", category: "FOREX", name: "British Pound / New Zealand Dollar", native: { xbtfx: "GBPNZD" } },
  { display: "AUD/JPY", category: "FOREX", name: "Australian Dollar / Japanese Yen", native: { xbtfx: "AUDJPY" } },
  { display: "AUD/CAD", category: "FOREX", name: "Australian Dollar / Canadian Dollar", native: { xbtfx: "AUDCAD" } },
  { display: "AUD/CHF", category: "FOREX", name: "Australian Dollar / Swiss Franc", native: { xbtfx: "AUDCHF" } },
  { display: "AUD/NZD", category: "FOREX", name: "Australian Dollar / New Zealand Dollar", native: { xbtfx: "AUDNZD" } },
  { display: "NZD/JPY", category: "FOREX", name: "New Zealand Dollar / Japanese Yen", native: { xbtfx: "NZDJPY" } },
  { display: "NZD/CAD", category: "FOREX", name: "New Zealand Dollar / Canadian Dollar", native: { xbtfx: "NZDCAD" } },
  { display: "NZD/CHF", category: "FOREX", name: "New Zealand Dollar / Swiss Franc", native: { xbtfx: "NZDCHF" } },
  { display: "CAD/JPY", category: "FOREX", name: "Canadian Dollar / Japanese Yen", native: { xbtfx: "CADJPY" } },
  { display: "CAD/CHF", category: "FOREX", name: "Canadian Dollar / Swiss Franc", native: { xbtfx: "CADCHF" } },
  { display: "CHF/JPY", category: "FOREX", name: "Swiss Franc / Japanese Yen", native: { xbtfx: "CHFJPY" } },
  { display: "USD/MXN", category: "FOREX", name: "US Dollar / Mexican Peso", native: { xbtfx: "USDMXN" } },
  { display: "USD/ZAR", category: "FOREX", name: "US Dollar / South African Rand", native: { xbtfx: "USDZAR" } },
  { display: "USD/TRY", category: "FOREX", name: "US Dollar / Turkish Lira", native: { xbtfx: "USDTRY" } },
  { display: "USD/SEK", category: "FOREX", name: "US Dollar / Swedish Krona", native: { xbtfx: "USDSEK" } },
  { display: "USD/NOK", category: "FOREX", name: "US Dollar / Norwegian Krone", native: { xbtfx: "USDNOK" } },
  { display: "USD/SGD", category: "FOREX", name: "US Dollar / Singapore Dollar", native: { xbtfx: "USDSGD" } },
  { display: "USD/HKD", category: "FOREX", name: "US Dollar / Hong Kong Dollar", native: { xbtfx: "USDHKD" } },
  { display: "USD/CNH", category: "FOREX", name: "US Dollar / Offshore Yuan", native: { xbtfx: "USDCNH" } },
  { display: "USD/PLN", category: "FOREX", name: "US Dollar / Polish Zloty", native: { xbtfx: "USDPLN" } },

  // ---------------- COMMODITIES ----------------
  { display: "XAU/USD", category: "COMMODITIES", name: "Gold", native: { bybit: "XAUUSDT", bitget: "GOLDUSDT", weex: "GOLDUSDT", xbtfx: "XAUUSD" } },
  { display: "XAG/USD", category: "COMMODITIES", name: "Silver", native: { bybit: "XAGUSDT", bitget: "SILVERUSDT", weex: "SILVERUSDT", xbtfx: "XAGUSD" } },
  { display: "WTI/USD", category: "COMMODITIES", name: "WTI Crude Oil", native: { bybit: "WTIUSDT", bitget: "CRUDEUSDT", weex: "OILUSDT", xbtfx: "WTIUSD" } },
  { display: "BRN/USD", category: "COMMODITIES", name: "Brent Crude Oil", native: { xbtfx: "BRNUSD" } },
  { display: "XPT/USD", category: "COMMODITIES", name: "Platinum", native: { xbtfx: "XPTUSD" } },
  { display: "XPD/USD", category: "COMMODITIES", name: "Palladium", native: { xbtfx: "XPDUSD" } },
  { display: "NGAS/USD", category: "COMMODITIES", name: "Natural Gas", native: { xbtfx: "NGASUSD" } },
  { display: "COPPER/USD", category: "COMMODITIES", name: "Copper", native: { xbtfx: "COPPER" } },
  { display: "XAU/EUR", category: "COMMODITIES", name: "Gold / Euro", native: { xbtfx: "XAUEUR" } },
  { display: "COCOA/USD", category: "COMMODITIES", name: "Cocoa", native: { xbtfx: "COCOA" } },
  { display: "COFFEE/USD", category: "COMMODITIES", name: "Coffee", native: { xbtfx: "COFFEE" } },
  { display: "SUGAR/USD", category: "COMMODITIES", name: "Sugar", native: { xbtfx: "SUGAR" } },
  { display: "WHEAT/USD", category: "COMMODITIES", name: "Wheat", native: { xbtfx: "WHEAT" } },
  { display: "CORN/USD", category: "COMMODITIES", name: "Corn", native: { xbtfx: "CORN" } },
  { display: "SOYBEAN/USD", category: "COMMODITIES", name: "Soybean", native: { xbtfx: "SOYBEAN" } },

  // ---------------- INDICES ----------------
  { display: "SPX500", category: "INDICES", name: "S&P 500", native: { bybit: "SPX500USDT", bitget: "SP500USDT", weex: "SPX500USDT", xbtfx: "SPX500" } },
  { display: "NAS100", category: "INDICES", name: "Nasdaq 100", native: { bybit: "NDXUSDT", bitget: "NASDAQUSDT", weex: "NAS100USDT", xbtfx: "NAS100" } },
  { display: "US30", category: "INDICES", name: "Dow Jones 30", native: { bybit: "DJIUSDT", bitget: "DJ30USDT", weex: "DJ30USDT", xbtfx: "US30" } },
  { display: "US2000", category: "INDICES", name: "Russell 2000", native: { xbtfx: "US2000" } },
  { display: "GER40", category: "INDICES", name: "DAX 40", native: { xbtfx: "GER40" } },
  { display: "UK100", category: "INDICES", name: "FTSE 100", native: { xbtfx: "UK100" } },
  { display: "JP225", category: "INDICES", name: "Nikkei 225", native: { xbtfx: "JP225" } },
  { display: "FRA40", category: "INDICES", name: "CAC 40", native: { xbtfx: "FRA40" } },
  { display: "EU50", category: "INDICES", name: "Euro Stoxx 50", native: { xbtfx: "EU50" } },
  { display: "ESP35", category: "INDICES", name: "IBEX 35", native: { xbtfx: "ESP35" } },
  { display: "AUS200", category: "INDICES", name: "ASX 200", native: { xbtfx: "AUS200" } },
  { display: "HK50", category: "INDICES", name: "Hang Seng 50", native: { xbtfx: "HK50" } },
  { display: "CHINA50", category: "INDICES", name: "China A50", native: { xbtfx: "CHINA50" } },
  { display: "SWI20", category: "INDICES", name: "SMI 20", native: { xbtfx: "SWI20" } },
  { display: "NETH25", category: "INDICES", name: "AEX 25", native: { xbtfx: "NETH25" } },
  { display: "DXY", category: "INDICES", name: "US Dollar Index", native: { xbtfx: "USDX" } },

  // ---------------- STOCKS ----------------
  { display: "AAPL", category: "STOCKS", name: "Apple Inc.", native: { bybit: "AAPLUSDT", bitget: "AAPLUSDT", weex: "AAPLUSDT", xbtfx: "AAPL.US" } },
  { display: "TSLA", category: "STOCKS", name: "Tesla Inc.", native: { bybit: "TSLAUSDT", bitget: "TSLAUSDT", weex: "TSLAUSDT", xbtfx: "TSLA.US" } },
  { display: "NVDA", category: "STOCKS", name: "NVIDIA Corp.", native: { bybit: "NVDAUSDT", bitget: "NVDAUSDT", weex: "NVDAUSDT", xbtfx: "NVDA.US" } },
  { display: "AMZN", category: "STOCKS", name: "Amazon.com Inc.", native: { bybit: "AMZNUSDT", bitget: "AMZNUSDT", xbtfx: "AMZN.US" } },
  { display: "MSFT", category: "STOCKS", name: "Microsoft Corp.", native: { bybit: "MSFTUSDT", xbtfx: "MSFT.US" } },
  { display: "META", category: "STOCKS", name: "Meta Platforms", native: { bybit: "METAUSDT", xbtfx: "META.US" } },
  { display: "GOOGL", category: "STOCKS", name: "Alphabet Inc.", native: { bybit: "GOOGLUSDT", xbtfx: "GOOGL.US" } },
  { display: "COIN", category: "STOCKS", name: "Coinbase Global", native: { bybit: "COINUSDT", xbtfx: "COIN.US" } },
  { display: "NFLX", category: "STOCKS", name: "Netflix Inc.", native: { bybit: "NFLXUSDT", xbtfx: "NFLX.US" } },
  { display: "AMD", category: "STOCKS", name: "Advanced Micro Devices", native: { bybit: "AMDUSDT", xbtfx: "AMD.US" } },
  { display: "INTC", category: "STOCKS", name: "Intel Corp.", native: { bybit: "INTCUSDT", xbtfx: "INTC.US" } },
  { display: "BABA", category: "STOCKS", name: "Alibaba Group", native: { bybit: "BABAUSDT", xbtfx: "BABA.US" } },
  { display: "MSTR", category: "STOCKS", name: "MicroStrategy", native: { bybit: "MSTRUSDT", xbtfx: "MSTR.US" } },
  { display: "PLTR", category: "STOCKS", name: "Palantir Technologies", native: { bybit: "PLTRUSDT", xbtfx: "PLTR.US" } },
  { display: "MARA", category: "STOCKS", name: "MARA Holdings", native: { bybit: "MARAUSDT", xbtfx: "MARA.US" } },
  { display: "RIOT", category: "STOCKS", name: "Riot Platforms", native: { xbtfx: "RIOT.US" } },
  { display: "HOOD", category: "STOCKS", name: "Robinhood Markets", native: { xbtfx: "HOOD.US" } },
  { display: "DIS", category: "STOCKS", name: "Walt Disney Co.", native: { xbtfx: "DIS.US" } },
  { display: "JPM", category: "STOCKS", name: "JPMorgan Chase", native: { xbtfx: "JPM.US" } },
  { display: "V", category: "STOCKS", name: "Visa Inc.", native: { xbtfx: "V.US" } },
  { display: "MA", category: "STOCKS", name: "Mastercard Inc.", native: { xbtfx: "MA.US" } },
  { display: "BA", category: "STOCKS", name: "Boeing Co.", native: { xbtfx: "BA.US" } },
  { display: "KO", category: "STOCKS", name: "Coca-Cola Co.", native: { xbtfx: "KO.US" } },
  { display: "PEP", category: "STOCKS", name: "PepsiCo Inc.", native: { xbtfx: "PEP.US" } },
  { display: "WMT", category: "STOCKS", name: "Walmart Inc.", native: { xbtfx: "WMT.US" } },
  { display: "XOM", category: "STOCKS", name: "Exxon Mobil", native: { xbtfx: "XOM.US" } },
  { display: "PFE", category: "STOCKS", name: "Pfizer Inc.", native: { xbtfx: "PFE.US" } },
  { display: "UBER", category: "STOCKS", name: "Uber Technologies", native: { xbtfx: "UBER.US" } },
  { display: "SHOP", category: "STOCKS", name: "Shopify Inc.", native: { xbtfx: "SHOP.US" } },
  { display: "SQ", category: "STOCKS", name: "Block Inc.", native: { xbtfx: "SQ.US" } },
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
