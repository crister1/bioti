import { useEffect, useMemo, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Search, X, ChevronDown, Star } from "lucide-react";
import { getSymbolUniverse } from "@/lib/market/symbols.functions";
import { ASSET_TABS, type MarketAssetType, type MarketSymbol } from "@/lib/market/symbol-types";

const FALLBACK: MarketSymbol[] = [
  { symbol: "BTC/USDT", type: "crypto", venue: "mexc" },
  { symbol: "ETH/USDT", type: "crypto", venue: "mexc" },
  { symbol: "SOL/USDT", type: "crypto", venue: "mexc" },
  { symbol: "EUR/USD", type: "forex", venue: "pyth", pythSymbol: "FX.EUR/USD" },
  { symbol: "XAU/USD", type: "commodity", venue: "pyth", pythSymbol: "Metal.XAU/USD" },
];

let universeCache: MarketSymbol[] | null = null;

export function useSymbolUniverse() {
  const load = useServerFn(getSymbolUniverse);
  const [items, setItems] = useState<MarketSymbol[]>(universeCache ?? FALLBACK);
  const [loading, setLoading] = useState(!universeCache);

  useEffect(() => {
    if (universeCache) return;
    let alive = true;
    void (async () => {
      try {
        const res = await load({});
        if (!alive || !res.items?.length) return;
        universeCache = res.items as MarketSymbol[];
        setItems(universeCache);
      } catch (e) {
        console.error("[symbols] universe load failed", e);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [load]);

  return { items, loading };
}

export function SymbolPicker({
  value,
  onChange,
  favorites = [],
  onToggleFavorite,
  className = "",
}: {
  value: MarketSymbol;
  onChange: (s: MarketSymbol) => void;
  favorites?: string[];
  onToggleFavorite?: (s: MarketSymbol) => void;
  className?: string;
}) {
  const { items, loading } = useSymbolUniverse();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<MarketAssetType>(value.type);
  const [q, setQ] = useState("");

  const results = useMemo(() => {
    const needle = q.trim().toUpperCase().replace(/\s+/g, "");
    const pool = items.filter((i) => (needle ? true : i.type === tab));
    const matched = needle
      ? pool.filter((i) => i.symbol.replace("/", "").includes(needle) || (i.name ?? "").toUpperCase().includes(needle))
      : pool;
    return matched.slice(0, 300);
  }, [items, tab, q]);

  return (
    <div className={className}>
      <button
        onClick={() => { setOpen(true); setQ(""); setTab(value.type); }}
        className="w-full flex items-center justify-between rounded-xl border border-border bg-card px-3 py-2.5 text-[13px] font-medium"
      >
        <span className="truncate">{value.symbol}</span>
        <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" />
      </button>

      {open ? (
        <div className="fixed inset-0 z-50 bg-background/95 backdrop-blur-sm flex flex-col">
          <div className="flex items-center gap-2 p-3">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <input
                autoFocus
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder={`Search ${items.length}+ pairs...`}
                className="w-full rounded-full border border-primary/60 bg-card pl-10 pr-4 py-3 text-sm outline-none"
              />
            </div>
            <button
              onClick={() => setOpen(false)}
              aria-label="Close search"
              className="h-9 w-9 rounded-full border border-primary/60 flex items-center justify-center"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex gap-1 px-3 pb-2 overflow-x-auto">
            {ASSET_TABS.map((t) => (
              <button
                key={t.key}
                onClick={() => setTab(t.key)}
                className={`rounded-full px-4 py-1.5 text-[13px] font-medium whitespace-nowrap ${
                  tab === t.key && !q ? "bg-foreground text-background" : "text-muted-foreground"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-border">
            {loading && items.length <= FALLBACK.length ? (
              <div className="p-6 text-center text-sm text-muted-foreground">Loading pairs from MEXC · Bitget · Pyth…</div>
            ) : null}
            {results.map((s) => (
              <div
                key={`${s.venue}:${s.type}:${s.symbol}`}
                className={`flex items-center gap-3 px-3 py-3 ${s.symbol === value.symbol ? "bg-primary/5" : ""}`}
              >
                <button className="flex-1 flex items-center gap-3 text-left" onClick={() => { onChange(s); setOpen(false); }}>
                  <span className="rounded-full border border-border px-2.5 py-1 text-[9px] uppercase tracking-widest text-muted-foreground">
                    {s.type}
                  </span>
                  <span className="text-base font-semibold">{s.symbol}</span>
                </button>
                <button
                  aria-label="Toggle favourite"
                  onClick={() => onToggleFavorite?.(s)}
                  className="p-1"
                >
                  <Star className={`h-4 w-4 ${favorites.includes(s.symbol) ? "fill-primary text-primary" : "text-muted-foreground"}`} />
                </button>
              </div>
            ))}
            {!results.length ? <div className="p-6 text-center text-sm text-muted-foreground">No pairs match “{q}”.</div> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
