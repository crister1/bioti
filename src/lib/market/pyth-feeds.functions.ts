import { createServerFn } from "@tanstack/react-start";

/**
 * Feed-ID registry for the Pyth WebSocket stream.
 * Hermes' `/v2/price_feeds` snapshot is fetched once and cached in worker memory
 * for 6h, so resolving 4,000+ display symbols costs a single upstream request.
 */

interface HermesFeed {
  id: string;
  attributes?: { symbol?: string; display_symbol?: string };
}

const TTL_MS = 6 * 60 * 60 * 1000;
const cache: { at: number; byDisplay: Record<string, string>; byFeed: Record<string, string> } = {
  at: 0,
  byDisplay: {},
  byFeed: {},
};

async function load(): Promise<void> {
  if (Date.now() - cache.at < TTL_MS && Object.keys(cache.byDisplay).length > 0) return;
  const res = await fetch("https://hermes.pyth.network/v2/price_feeds", { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`Hermes ${res.status}`);
  const feeds = (await res.json()) as HermesFeed[];
  const byDisplay: Record<string, string> = {};
  const byFeed: Record<string, string> = {};
  for (const f of feeds) {
    const id = f.id?.startsWith("0x") ? f.id : `0x${f.id}`;
    const d = f.attributes?.display_symbol;
    const s = f.attributes?.symbol;
    if (d) byDisplay[d] = id;
    if (s) byFeed[s] = id;
  }
  cache.byDisplay = byDisplay;
  cache.byFeed = byFeed;
  cache.at = Date.now();
}

/** Resolve any mix of display symbols ("EUR/USD") and full feed symbols ("FX.EUR/USD") to feed IDs. */
export const getPythFeedIds = createServerFn({ method: "GET" })
  .inputValidator((raw: unknown) => {
    const d = raw as { symbols?: string[] } | undefined;
    return { symbols: Array.isArray(d?.symbols) ? d!.symbols.slice(0, 8000) : [] };
  })
  .handler(async ({ data }) => {
    await load();
    const map: Record<string, string> = {};
    if (data.symbols.length === 0) {
      // No filter -> return the whole universe keyed by display symbol.
      return { map: cache.byDisplay, total: Object.keys(cache.byDisplay).length };
    }
    for (const s of data.symbols) {
      const id = cache.byDisplay[s] ?? cache.byFeed[s];
      if (id) map[s] = id;
    }
    return { map, total: Object.keys(map).length };
  });
