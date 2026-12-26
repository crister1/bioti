import { createServerFn } from "@tanstack/react-start";
import type { Candle } from "@/lib/smc/types";
import { TRADFI_CATALOG } from "./tradfi-catalog";
import { fetchDerivCandles } from "./deriv";
import { findOandaAsset, OANDA_CATALOG } from "./oanda-catalog";

/** Live OANDA midpoints for a list of display symbols (polled; edge runtime can't hold streams). */
export const getOandaPrices = createServerFn({ method: "GET" })
  .inputValidator((raw: unknown) => ({ symbols: ((raw as { symbols?: string[] })?.symbols ?? []).slice(0, 100) }))
  .handler(async ({ data }) => {
    const map = new Map(OANDA_CATALOG.map((a) => [a.instrument, a.display]));
    const insts = data.symbols.map((s) => findOandaAsset(s)?.instrument).filter((x): x is string => !!x);
    try {
      const { fetchOandaMidPrices } = await import("./oanda.server");
      const rows = await fetchOandaMidPrices(insts);
      return rows.map((r) => ({ symbol: map.get(r.instrument) ?? r.instrument, price: r.price, ts: r.ts }));
    } catch (e) {
      console.warn("[oanda] pricing failed", (e as Error).message);
      return [];
    }
  });

type TF = "M1" | "M5" | "M15" | "M30" | "1H" | "4H" | "1D";

const MEXC_TF: Record<TF, string> = {
  M1: "1m", M5: "5m", M15: "15m", M30: "30m", "1H": "60m", "4H": "4h", "1D": "1d",
};
const BITGET_TF: Record<TF, string> = {
  M1: "1min", M5: "5min", M15: "15min", M30: "30min", "1H": "1h", "4H": "4h", "1D": "1day",
};

function normalizeCryptoSymbol(sym: string): string {
  return sym.replace("/", "").toUpperCase();
}

const TF_MS: Record<TF, number> = {
  M1: 60_000, M5: 300_000, M15: 900_000, M30: 1_800_000, "1H": 3_600_000, "4H": 14_400_000, "1D": 86_400_000,
};

/**
 * MEXC hard-caps a single klines call at 500 rows and ignores a lone `endTime`, so deeper
 * history is paged backwards with an explicit startTime + endTime window.
 */
async function fetchMexc(symbol: string, tf: TF, limit: number): Promise<Candle[]> {
  const s = normalizeCryptoSymbol(symbol);
  const target = Math.min(Math.max(1, Math.floor(limit)), 50_000);
  const byTs = new Map<number, Candle>();
  const span = TF_MS[tf] * 500;
  let endTime: number | undefined;

  let previousOldest = Infinity;
  while (byTs.size < target) {
    const params = new URLSearchParams({ symbol: s, interval: MEXC_TF[tf], limit: "500" });
    if (endTime != null) {
      params.set("startTime", String(endTime - span));
      params.set("endTime", String(endTime));
    }
    const res = await fetch(`https://api.mexc.com/api/v3/klines?${params.toString()}`);
    if (!res.ok) {
      if (byTs.size) break;
      throw new Error(`MEXC ${res.status}`);
    }
    const rows = (await res.json()) as unknown[][];
    if (!rows.length) break;
    for (const r of rows) {
      const ts = Number(r[0]);
      byTs.set(ts, { ts, open: Number(r[1]), high: Number(r[2]), low: Number(r[3]), close: Number(r[4]), volume: Number(r[5]) });
    }
    const oldest = Math.min(...rows.map((r) => Number(r[0])));
    if (!Number.isFinite(oldest) || oldest >= previousOldest) break;
    previousOldest = oldest;
    endTime = oldest - 1;
    if (rows.length < 500) break;
  }

  return [...byTs.values()].sort((a, b) => a.ts - b.ts).slice(-target);
}

async function fetchBitget(symbol: string, tf: TF, limit: number): Promise<Candle[]> {
  const s = normalizeCryptoSymbol(symbol), target = Math.max(1, Math.floor(limit));
  const byTs = new Map<number, Candle>(); let endTime: number | undefined, previousOldest = Infinity;
  while (byTs.size < target) {
    const params = new URLSearchParams({symbol:s,granularity:BITGET_TF[tf],limit:"1000"});
    if(endTime!=null) params.set("endTime",String(endTime));
    const res=await fetch(`https://api.bitget.com/api/v2/spot/market/candles?${params}`);
    if(!res.ok){if(byTs.size)break;throw new Error(`Bitget ${res.status}`);}
    const j=(await res.json()) as {data?:string[][]}; const rows=j.data??[]; if(!rows.length)break;
    for(const r of rows){const ts=Number(r[0]);if(Number.isFinite(ts))byTs.set(ts,{ts,open:Number(r[1]),high:Number(r[2]),low:Number(r[3]),close:Number(r[4]),volume:Number(r[5])});}
    const oldest=Math.min(...rows.map(r=>Number(r[0])));if(!Number.isFinite(oldest)||oldest>=previousOldest)break;
    previousOldest=oldest;endTime=oldest-1;if(rows.length<1000)break;
  }
  return [...byTs.values()].sort((a,b)=>a.ts-b.ts).slice(-target);
}

/** Pyth Benchmarks (TradingView shim) resolutions. */
const PYTH_RES: Record<TF, string> = {
  M1: "1", M5: "5", M15: "15", M30: "30", "1H": "60", "4H": "240", "1D": "D",
};
const TF_SECONDS: Record<TF, number> = {
  M1: 60, M5: 300, M15: 900, M30: 1800, "1H": 3600, "4H": 14400, "1D": 86400,
};

/** Resolve a display symbol ("EUR/USD") to a full Pyth feed symbol ("FX.EUR/USD"). */
async function resolvePythSymbol(symbol: string): Promise<string | null> {
  const q = symbol.replace("/", "");
  const res = await fetch(`https://hermes.pyth.network/v2/price_feeds?query=${encodeURIComponent(q)}`);
  if (!res.ok) return null;
  const feeds = (await res.json()) as Array<{ id: string; attributes?: { symbol?: string; display_symbol?: string } }>;
  const hit = feeds.find((f) => f.attributes?.display_symbol === symbol) ?? feeds[0];
  return hit?.attributes?.symbol ?? null;
}

/**
 * OHLCV for forex / commodities / indices / stocks via the Pyth Benchmarks
 * TradingView shim — decentralised, geo-agnostic and free of Web2 rate limits.
 */
async function fetchPyth(symbol: string, pythSymbol: string | undefined, tf: TF, limit: number): Promise<Candle[]> {
  const feed = pythSymbol ?? (await resolvePythSymbol(symbol));
  if (!feed) return [];
  const to = Math.floor(Date.now() / 1000);
  const from = to - TF_SECONDS[tf] * Math.max(1, Math.floor(limit));
  const url = `https://benchmarks.pyth.network/v1/shims/tradingview/history?symbol=${encodeURIComponent(feed)}&resolution=${PYTH_RES[tf]}&from=${from}&to=${to}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Pyth ${res.status}`);
  const j = (await res.json()) as { s: string; t?: number[]; o?: number[]; h?: number[]; l?: number[]; c?: number[]; v?: number[] };
  if (j.s !== "ok" || !j.t) return [];
  return j.t.map((t, i) => ({
    ts: t * 1000,
    open: j.o![i],
    high: j.h![i],
    low: j.l![i],
    close: j.c![i],
    volume: j.v?.[i] ?? 0,
  }));
}

/* ---------------- TradFi stream providers (REST history) ---------------- */

const BYBIT_TF: Record<TF, string> = {
  M1: "1", M5: "5", M15: "15", M30: "30", "1H": "60", "4H": "240", "1D": "D",
};

async function fetchBybitKlines(category: "spot" | "linear", symbol: string, tf: TF, limit: number): Promise<Candle[]> {
  const target = Math.max(1, Math.floor(limit));
  const byTs = new Map<number, Candle>();
  let end: number | undefined;
  let previousOldest = Infinity;
  while (byTs.size < target) {
    const params = new URLSearchParams({ category, symbol, interval: BYBIT_TF[tf], limit: "1000" });
    if (end != null) params.set("end", String(end));
    const res = await fetch(`https://api.bybit.com/v5/market/kline?${params}`);
    if (!res.ok) { if (byTs.size) break; throw new Error(`Bybit ${category} ${res.status}`); }
    const j = (await res.json()) as { retCode?: number; result?: { list?: string[][] } };
    if (j.retCode && j.retCode !== 0) throw new Error(`Bybit ${category} code ${j.retCode}`);
    const rows = j.result?.list ?? [];
    if (!rows.length) break;
    for (const r of rows) { const ts=Number(r[0]); if(Number.isFinite(ts)) byTs.set(ts,{ts,open:Number(r[1]),high:Number(r[2]),low:Number(r[3]),close:Number(r[4]),volume:Number(r[5])}); }
    const oldest=Math.min(...rows.map(r=>Number(r[0])));
    if(!Number.isFinite(oldest)||oldest>=previousOldest) break;
    previousOldest=oldest; end=oldest-1;
    if(rows.length<1000) break;
  }
  return [...byTs.values()].sort((a,b)=>a.ts-b.ts).slice(-target);
}
async function fetchBybitSpot(symbol: string, tf: TF, limit: number): Promise<Candle[]> {
  return fetchBybitKlines("spot", symbol, tf, limit);
}
const BITGET_MIX_TF: Record<TF, string> = {
  M1: "1m", M5: "5m", M15: "15m", M30: "30m", "1H": "1H", "4H": "4H", "1D": "1D",
};

async function fetchBybitLinear(native: string, tf: TF, limit: number): Promise<Candle[]> {
  return fetchBybitKlines("linear", native, tf, limit);
}

async function fetchBitgetMix(native: string, tf: TF, limit: number): Promise<Candle[]> {
  const target=Math.max(1,Math.floor(limit)), byTs=new Map<number,Candle>();
  let endTime:number|undefined, previousOldest=Infinity;
  while(byTs.size<target){
    const params=new URLSearchParams({symbol:native,productType:"USDT-FUTURES",granularity:BITGET_MIX_TF[tf],limit:"1000"});
    if(endTime!=null)params.set("endTime",String(endTime));
    const res=await fetch(`https://api.bitget.com/api/v2/mix/market/candles?${params}`);
    if(!res.ok){if(byTs.size)break;throw new Error(`BitgetMix ${res.status}`);}
    const j=(await res.json()) as {data?:string[][]},rows=j.data??[];
    if(!rows.length)break;
    for(const r of rows){const ts=Number(r[0]);if(Number.isFinite(ts))byTs.set(ts,{ts,open:Number(r[1]),high:Number(r[2]),low:Number(r[3]),close:Number(r[4]),volume:Number(r[5])});}
    const oldest=Math.min(...rows.map(r=>Number(r[0])));
    if(!Number.isFinite(oldest)||oldest>=previousOldest)break;
    previousOldest=oldest;endTime=oldest-1;if(rows.length<1000)break;
  }
  return [...byTs.values()].sort((a,b)=>a.ts-b.ts).slice(-target);
}

/** Ordered REST attempts for a catalog display symbol. */
async function fetchTradfiStreamHistory(symbol: string, tf: TF, limit: number): Promise<Candle[]> {
  const asset = TRADFI_CATALOG.find((a) => a.display === symbol);
  if (!asset) return [];
  const attempts: Array<() => Promise<Candle[]>> = [];
  if (asset.native.bybit) attempts.push(() => fetchBybitLinear(asset.native.bybit!, tf, limit));
  if (asset.native.bitget) attempts.push(() => fetchBitgetMix(asset.native.bitget!, tf, limit));
  if (asset.native.weex) attempts.push(() => fetchBitgetMix(asset.native.weex!, tf, limit));
  for (const run of attempts) {
    try {
      const c = await run();
      if (c.length > 0) return c;
    } catch (e) {
      console.warn("[ohlcv] tradfi provider failed", symbol, (e as Error).message);
    }
  }
  return [];
}

/* ---------------- Perpetual futures (REST history) ---------------- */

const MEXC_CONTRACT_TF: Record<TF, string> = {
  M1: "Min1", M5: "Min5", M15: "Min15", M30: "Min30", "1H": "Min60", "4H": "Hour4", "1D": "Day1",
};

async function fetchMexcContract(native: string, tf: TF, limit: number): Promise<Candle[]> {
  const sym = native.replace(/USDT$/, "_USDT");
  const target = Math.max(1, Math.floor(limit));
  const stepSeconds = TF_MS[tf] / 1000;
  const pageSeconds = stepSeconds * 2000;
  const byTs = new Map<number, Candle>();
  let end = Math.floor(Date.now() / 1000);
  let previousOldest = Infinity;
  while (byTs.size < target) {
    const start = Math.max(0, end - pageSeconds);
    const url = `https://contract.mexc.com/api/v1/contract/kline/${sym}?interval=${MEXC_CONTRACT_TF[tf]}&start=${start}&end=${end}`;
    const res = await fetch(url);
    if (!res.ok) { if (byTs.size) break; throw new Error(`MEXC-perp ${res.status}`); }
    const j = (await res.json()) as { data?: { time?: number[]; open?: number[]; high?: number[]; low?: number[]; close?: number[]; vol?: number[] } };
    const d = j.data;
    if (!d?.time?.length) break;
    for (let i=0;i<d.time.length;i++) {
      const ts=Number(d.time[i])*1000;
      byTs.set(ts,{ts,open:Number(d.open?.[i]),high:Number(d.high?.[i]),low:Number(d.low?.[i]),close:Number(d.close?.[i]),volume:Number(d.vol?.[i]??0)});
    }
    const oldest=Math.min(...d.time.map(Number));
    if(!Number.isFinite(oldest)||oldest>=previousOldest)break;
    previousOldest=oldest;end=oldest-1;
    if(d.time.length<2000)break;
  }
  return [...byTs.values()].sort((a,b)=>a.ts-b.ts).slice(-target);
}

/** Perp display symbols end with ".P" — try Bybit linear, MEXC futures, then Bitget mix. */
async function fetchPerp(symbol: string, tf: TF, limit: number): Promise<Candle[]> {
  const native = symbol.replace(".P", "").replace("/", "").toUpperCase();
  const attempts = [
    () => fetchBybitLinear(native, tf, limit),
    () => fetchMexcContract(native, tf, limit),
    () => fetchBitgetMix(native, tf, limit),
  ];
  for (const run of attempts) {
    try {
      const c = await run();
      if (c.length > 0) return c;
    } catch (e) {
      console.warn("[ohlcv] perp provider failed", symbol, (e as Error).message);
    }
  }
  return [];
}

export const getOhlcv = createServerFn({ method: "GET" })
  .inputValidator((raw: unknown) => {
    const d = raw as { symbol?: string; timeframe?: TF; limit?: number; assetType?: string; pythSymbol?: string };
    if (!d?.symbol || !d?.timeframe) throw new Error("symbol/timeframe required");
    return {
      symbol: d.symbol,
      timeframe: d.timeframe,
      limit: d.limit ?? 500,
      assetType: d.assetType ?? "crypto",
      pythSymbol: d.pythSymbol,
    };
  })
  .handler(async ({ data }) => {
    // Deriv synthetic indices — isolated provider, never touches Pyth/MEXC paths.
    if (data.assetType === "synthetic") {
      try {
        const candles = await fetchDerivCandles(data.symbol, data.timeframe, data.limit);
        return { source: "deriv", candles: candles as Candle[] };
      } catch (e) {
        console.warn("[ohlcv] Deriv failed", (e as Error).message);
        return { source: "none", candles: [] as Candle[] };
      }
    }
    // Perpetual futures contracts.
    if (data.symbol.endsWith(".P")) {
      const perp = await fetchPerp(data.symbol, data.timeframe, data.limit);
      return { source: perp.length ? "perp" : "none", candles: perp };
    }
    // Non-crypto: OANDA practice first, then stream-provider REST history, then Pyth.
    if (data.assetType !== "crypto") {
      const oa = findOandaAsset(data.symbol);
      if (oa) {
        try {
          const { fetchOandaCandles } = await import("./oanda.server");
          const candles = await fetchOandaCandles(oa.instrument, data.timeframe, data.limit);
          if (candles.length > 0) return { source: "oanda", candles };
        } catch (e) {
          console.warn("[ohlcv] OANDA failed", data.symbol, (e as Error).message);
        }
      }
      const streamed = await fetchTradfiStreamHistory(data.symbol, data.timeframe, data.limit);
      if (streamed.length > 0) return { source: "tradfi", candles: streamed };
      try {
        const candles = await fetchPyth(data.symbol, data.pythSymbol, data.timeframe, data.limit);
        return { source: "pyth", candles };
      } catch (e) {
        console.error("[ohlcv] Pyth failed", (e as Error).message);
        return { source: "none", candles: [] as Candle[] };
      }
    }
    try {
      const candles = await fetchMexc(data.symbol, data.timeframe, data.limit);
      if (candles.length > 0) return { source: "mexc", candles };
    } catch (e) {
      console.warn("[ohlcv] MEXC failed", (e as Error).message);
    }
    try {
      const candles = await fetchBitget(data.symbol, data.timeframe, data.limit);
      if (candles.length > 0) return { source: "bitget", candles };
    } catch (e) {
      console.warn("[ohlcv] Bitget failed", (e as Error).message);
    }
    // Some listed tokens have no MEXC/Bitget market — try Bybit spot, then its perp book.
    const native = normalizeCryptoSymbol(data.symbol);
    for (const run of [
      () => fetchBybitSpot(native, data.timeframe, data.limit),
      () => fetchBybitLinear(native, data.timeframe, data.limit),
    ]) {
      try {
        const candles = await run();
        if (candles.length > 0) return { source: "bybit", candles };
      } catch (e) {
        console.warn("[ohlcv] Bybit failed", data.symbol, (e as Error).message);
      }
    }
    return { source: "none", candles: [] as Candle[] };
  });

// Pyth Hermes latest price for tradfi symbols. Feed IDs — public.
const PYTH_FEEDS: Record<string, string> = {
  "XAU/USD": "0x765d2ba906dbc32ca17cc11f5310a89e9ee1f6420508c63861f2f8ba4ee34bb2",
  "EUR/USD": "0xa995d00bb36a63cef7fd2c287dc105fc8f3d93779f062f09551b0af3e81ec30b",
  "GBP/USD": "0x84c2dde9633d93d1bcad84e7dc41c9d56578b7ec52fabedc1f335d673df0a7c1",
  "USD/JPY": "0xef2c98c804ba503c6a707e38be4dfbb16683775f195b091252bf24693042fd52",
  "XTI/USD": "0xb84acd7cea56cef8f0836d5f4a1a5a05eeda66d13c0a08bda9e6b8fdfd67d5eb",
  SPX: "0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
  NDX: "0x92fe48f8cc7f3d34a3aecbb2f95c9c1a1e2fa5b8b3d3f5a3f0a1e4a0d3f2b3c4",
  AAPL: "0x49f6b65cb1de6b10eaf75e7c03ca029c306d0357e91b5311b175084a5ad55688",
  NVDA: "0xb1073854ed24cbc755dc527418f52b7d271f6cc967bbf8d8129112b18860a593",
};

export const getPythPrice = createServerFn({ method: "GET" })
  .inputValidator((raw: unknown) => {
    const d = raw as { symbol?: string; feedId?: string };
    if (!d?.symbol) throw new Error("symbol required");
    return { symbol: d.symbol, feedId: d.feedId };
  })
  .handler(async ({ data }) => {
    let id = data.feedId ?? PYTH_FEEDS[data.symbol];
    if (!id) {
      // Fall back to the Hermes feed registry so any listed asset resolves.
      const q = data.symbol.replace("/", "");
      const r = await fetch(`https://hermes.pyth.network/v2/price_feeds?query=${encodeURIComponent(q)}`);
      if (r.ok) {
        const feeds = (await r.json()) as Array<{ id: string; attributes?: { display_symbol?: string } }>;
        id = (feeds.find((f) => f.attributes?.display_symbol === data.symbol) ?? feeds[0])?.id;
      }
    }
    if (!id) return { symbol: data.symbol, price: null, ts: Date.now() };
    const url = `https://hermes.pyth.network/v2/updates/price/latest?ids[]=${id.startsWith("0x") ? id : `0x${id}`}`;
    const res = await fetch(url);
    if (!res.ok) return { symbol: data.symbol, price: null, ts: Date.now() };
    const j = (await res.json()) as { parsed?: Array<{ price: { price: string; expo: number; conf: string; publish_time: number } }> };
    const p = j.parsed?.[0]?.price;
    if (!p) return { symbol: data.symbol, price: null, ts: Date.now() };
    const price = Number(p.price) * Math.pow(10, p.expo);
    const conf = Number(p.conf) * Math.pow(10, p.expo);
    return { symbol: data.symbol, price, confidence: conf, ts: p.publish_time * 1000 };
  });

/**
 * Batched REST fallback for the WebSocket stream (cold start / socket down).
 * Feed IDs are chunked so thousands of symbols cost a handful of requests
 * instead of one request per asset. Output shape matches getPythPrice.
 */
export const getPythPrices = createServerFn({ method: "GET" })
  .inputValidator((raw: unknown) => {
    const d = raw as { feeds?: Array<{ symbol: string; feedId: string }> } | undefined;
    return { feeds: Array.isArray(d?.feeds) ? d!.feeds.slice(0, 4000) : [] };
  })
  .handler(async ({ data }) => {
    const CHUNK = 50;
    const bySymbol = new Map<string, string>();
    for (const f of data.feeds) {
      const id = f.feedId.startsWith("0x") ? f.feedId : `0x${f.feedId}`;
      bySymbol.set(id.toLowerCase(), f.symbol);
    }
    const ids = [...bySymbol.keys()];
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += CHUNK) chunks.push(ids.slice(i, i + CHUNK));

    const results = await Promise.all(
      chunks.map(async (chunk) => {
        const qs = chunk.map((id) => `ids[]=${id}`).join("&");
        try {
          const res = await fetch(`https://hermes.pyth.network/v2/updates/price/latest?${qs}&parsed=true`);
          if (!res.ok) return [];
          const j = (await res.json()) as {
            parsed?: Array<{ id: string; price: { price: string; expo: number; conf: string; publish_time: number } }>;
          };
          return (j.parsed ?? []).map((row) => {
            const scale = Math.pow(10, row.price.expo);
            const id = (row.id.startsWith("0x") ? row.id : `0x${row.id}`).toLowerCase();
            return {
              symbol: bySymbol.get(id) ?? id,
              price: Number(row.price.price) * scale,
              confidence: Number(row.price.conf) * scale,
              ts: row.price.publish_time * 1000,
            };
          });
        } catch {
          return [];
        }
      }),
    );
    return { quotes: results.flat() };
  });