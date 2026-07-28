import { createServerFn } from "@tanstack/react-start";
import type { MarketSymbol } from "./symbol-types";

/**
 * Symbol universe service.
 * - Crypto: MEXC spot (primary) merged with Bitget spot (fill-in).
 * - Forex / commodities / indices / stocks: Pyth Network Hermes feed registry.
 * Results are cached in worker memory for 6h so we never hammer the providers.
 */

const TTL_MS = 6 * 60 * 60 * 1000;
const cache: { at: number; items: MarketSymbol[] } = { at: 0, items: [] };

const CRYPTO_PRIORITY = ["BTC", "ETH", "SOL", "BNB", "XRP", "DOGE", "ADA", "AVAX", "LINK", "TON", "TRX", "DOT", "MATIC", "LTC", "SUI"];
const QUOTE_PRIORITY = ["USDT", "USDC", "USD"];

function rankCrypto(base: string, quote: string): number {
  const b = CRYPTO_PRIORITY.indexOf(base);
  const q = QUOTE_PRIORITY.indexOf(quote);
  return (b === -1 ? 500 : b) * 10 + (q === -1 ? 5 : q);
}

async function safeJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, { headers: { accept: "application/json" } });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function loadCrypto(): Promise<MarketSymbol[]> {
  const out = new Map<string, MarketSymbol>();

  const mexc = await safeJson<{ symbols: Array<{ baseAsset: string; quoteAsset: string; status: string; isSpotTradingAllowed?: boolean }> }>(
    "https://api.mexc.com/api/v3/exchangeInfo",
  );
  for (const s of mexc?.symbols ?? []) {
    if (s.isSpotTradingAllowed === false) continue;
    const key = `${s.baseAsset}/${s.quoteAsset}`;
    out.set(key, { symbol: key, type: "crypto", venue: "mexc" });
  }

  const bitget = await safeJson<{ data: Array<{ baseCoin: string; quoteCoin: string; status: string }> }>(
    "https://api.bitget.com/api/v2/spot/public/symbols",
  );
  for (const s of bitget?.data ?? []) {
    if (s.status !== "online") continue;
    const key = `${s.baseCoin}/${s.quoteCoin}`;
    if (!out.has(key)) out.set(key, { symbol: key, type: "crypto", venue: "bitget" });
  }

  return [...out.values()].sort((a, b) => {
    const [ab, aq] = a.symbol.split("/");
    const [bb, bq] = b.symbol.split("/");
    const d = rankCrypto(ab, aq) - rankCrypto(bb, bq);
    return d !== 0 ? d : a.symbol.localeCompare(b.symbol);
  });
}

/** Map Pyth asset_type -> our tab bucket. Unmapped types are dropped. */
function bucketPyth(assetType: string, base: string): MarketSymbol["type"] | null {
  switch (assetType) {
    case "FX":
      return "forex";
    case "Metal":
    case "Commodities":
      return "commodity";
    case "Rates":
    case "Crypto Index":
      return "index";
    case "Equity":
      // Pyth ships index proxies as equities; treat the classic index tickers as indices.
      return ["SPY", "QQQ", "DIA", "IWM", "SPX", "NDX"].includes(base) ? "index" : "stock";
    default:
      return null;
  }
}

interface PythFeed {
  id: string;
  attributes: { asset_type?: string; base?: string; quote_currency?: string; display_symbol?: string; symbol?: string; description?: string };
}

async function loadPyth(): Promise<MarketSymbol[]> {
  const feeds = await safeJson<PythFeed[]>("https://hermes.pyth.network/v2/price_feeds");
  const out: MarketSymbol[] = [];
  for (const f of feeds ?? []) {
    const a = f.attributes ?? {};
    if (!a.asset_type || !a.symbol || !a.base) continue;
    const type = bucketPyth(a.asset_type, a.base);
    if (!type) continue;
    out.push({
      symbol: a.display_symbol ?? `${a.base}/${a.quote_currency ?? "USD"}`,
      type,
      venue: "pyth",
      pythSymbol: a.symbol,
      name: a.description,
    });
  }
  const majors = ["EUR/USD", "GBP/USD", "USD/JPY", "XAU/USD", "XAG/USD", "XTI/USD", "SPY/USD", "QQQ/USD", "AAPL/USD", "NVDA/USD", "TSLA/USD"];
  return out.sort((x, y) => {
    const d = (majors.indexOf(x.symbol) === -1 ? 999 : majors.indexOf(x.symbol)) - (majors.indexOf(y.symbol) === -1 ? 999 : majors.indexOf(y.symbol));
    return d !== 0 ? d : x.symbol.localeCompare(y.symbol);
  });
}

export const getSymbolUniverse = createServerFn({ method: "GET" }).handler(async () => {
  if (cache.items.length > 0 && Date.now() - cache.at < TTL_MS) {
    return { items: cache.items, cached: true };
  }
  const [crypto, pyth] = await Promise.all([loadCrypto(), loadPyth()]);
  const items = [...crypto, ...pyth];
  if (items.length > 0) {
    cache.items = items;
    cache.at = Date.now();
  }
  return { items, cached: false };
});
