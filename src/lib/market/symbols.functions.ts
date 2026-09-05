import { createServerFn } from "@tanstack/react-start";
import type { MarketSymbol } from "./symbol-types";
import { TRADFI_CATALOG } from "./tradfi-catalog";
import { DERIV_CATALOG } from "./deriv-catalog";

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

/* ---------------- Perpetual futures universe ---------------- */

/** Perp display symbols carry a ".P" suffix, e.g. "BTC/USDT.P". */
async function loadPerps(): Promise<MarketSymbol[]> {
  const out = new Map<string, MarketSymbol>();
  const add = (base: string, quote: string, venue: string) => {
    const key = `${base}/${quote}.P`;
    if (!out.has(key)) out.set(key, { symbol: key, type: "crypto", venue, name: `${base} perpetual` });
  };

  const bybit = await safeJson<{ result?: { list?: Array<{ symbol: string; baseCoin: string; quoteCoin: string; status: string; contractType?: string }> } }>(
    "https://api.bybit.com/v5/market/instruments-info?category=linear&limit=1000",
  );
  for (const s of bybit?.result?.list ?? []) {
    if (s.status !== "Trading") continue;
    add(s.baseCoin, s.quoteCoin, "bybit-perp");
  }

  const mexc = await safeJson<{ data?: Array<{ symbol: string; baseCoin?: string; quoteCoin?: string; state?: number }> }>(
    "https://contract.mexc.com/api/v1/contract/detail",
  );
  for (const s of mexc?.data ?? []) {
    if (s.state !== 0) continue;
    const [base, quote] = s.symbol.split("_");
    if (!base || !quote) continue;
    add(base, quote, "mexc-perp");
  }

  const bitget = await safeJson<{ data?: Array<{ baseCoin: string; quoteCoin: string; symbolStatus: string; symbolType: string }> }>(
    "https://api.bitget.com/api/v2/mix/market/contracts?productType=USDT-FUTURES",
  );
  for (const s of bitget?.data ?? []) {
    if (s.symbolStatus !== "normal") continue;
    add(s.baseCoin, s.quoteCoin, "bitget-perp");
  }

  return [...out.values()].sort((a, b) => {
    const [ab, aq] = a.symbol.replace(".P", "").split("/");
    const [bb, bq] = b.symbol.replace(".P", "").split("/");
    const d = rankCrypto(ab, aq) - rankCrypto(bb, bq);
    return d !== 0 ? d : a.symbol.localeCompare(b.symbol);
  });
}

const CATEGORY_TO_TYPE: Record<string, MarketSymbol["type"]> = {
  FOREX: "forex",
  COMMODITIES: "commodity",
  INDICES: "index",
  STOCKS: "stock",
};

/** Streaming TradFi pairs (Bybit / Bitget / WEEX / XBTFX) surfaced in the picker. */
function loadStreamTradfi(): MarketSymbol[] {
  return TRADFI_CATALOG.map((a) => ({
    symbol: a.display,
    type: CATEGORY_TO_TYPE[a.category],
    venue: (Object.keys(a.native)[0] as string) ?? "xbtfx",
    name: a.name,
  }));
}

/** Deriv synthetic indices (own provider, isolated from Pyth/MEXC). */
function loadSynthetics(): MarketSymbol[] {
  return DERIV_CATALOG.map((a) => ({ symbol: a.display, type: "synthetic" as const, venue: "deriv", name: a.name }));
}

export const getSymbolUniverse = createServerFn({ method: "GET" }).handler(async () => {
  if (cache.items.length > 0 && Date.now() - cache.at < TTL_MS) {
    return { items: cache.items, cached: true };
  }
  // Pyth is temporarily disabled — TradFi comes from the stream providers only.
  const [crypto, perps] = await Promise.all([loadCrypto(), loadPerps()]);
  const seen = new Set([...crypto, ...perps].map((s) => s.symbol));
  const stream = loadStreamTradfi().filter((s) => !seen.has(s.symbol));
  // Only venues that actually serve OHLCV are exposed to the pickers.
  const items = [...crypto, ...perps, ...stream, ...loadSynthetics()].filter((s) => s.venue !== "pyth");
  if (items.length > 0) {
    cache.items = items;
    cache.at = Date.now();
  }
  return { items, cached: false };
});


