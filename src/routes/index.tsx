import { createFileRoute } from "@tanstack/react-router";
import { Search, ChevronDown, Heart, Star } from "lucide-react";
import { useState } from "react";
import { AppShell } from "@/components/AppShell";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Watchlist — BIÓTI" },
      { name: "description", content: "Track crypto, stocks, commodities and forex with SMC-grade insight." },
      { property: "og:title", content: "Watchlist — BIÓTI" },
      { property: "og:description", content: "Track crypto, stocks, commodities and forex with SMC-grade insight." },
    ],
  }),
  component: MarketPage,
});

type Row = { sym: string; name: string; price: string; chg: number; icon: string; color: string };

const CRYPTO: Row[] = [
  { sym: "BTC", name: "Bitcoin", price: "64,082.92", chg: -0.01, icon: "BTC", color: "from-orange-400 to-orange-600" },
  { sym: "ETH", name: "Ethereum", price: "1,858.49", chg: -0.01, icon: "ETH", color: "from-indigo-400 to-purple-600" },
  { sym: "SOL", name: "Solana", price: "73.92", chg: -0.02, icon: "SOL", color: "from-fuchsia-400 to-purple-600" },
  { sym: "DOGE", name: "Dogecoin", price: "0.069500", chg: 0.0, icon: "DOG", color: "from-yellow-400 to-orange-500" },
  { sym: "XRP", name: "XRP", price: "1.0898", chg: -0.01, icon: "XRP", color: "from-slate-300 to-slate-500" },
  { sym: "BNB", name: "BNB", price: "565.6500", chg: 0.0, icon: "BNB", color: "from-yellow-300 to-amber-500" },
];
const STOCKS: Row[] = [
  { sym: "AAPL", name: "Apple Inc.", price: "—", chg: 0, icon: "AAP", color: "from-slate-200 to-slate-400" },
  { sym: "TSLA", name: "Tesla", price: "—", chg: 0, icon: "TSL", color: "from-red-400 to-red-600" },
  { sym: "NFLX", name: "Netflix", price: "—", chg: 0, icon: "NFL", color: "from-red-500 to-red-700" },
  { sym: "NVDA", name: "NVIDIA", price: "—", chg: 0, icon: "NVD", color: "from-emerald-400 to-green-600" },
  { sym: "MSFT", name: "Microsoft", price: "—", chg: 0, icon: "MSF", color: "from-sky-400 to-blue-600" },
  { sym: "META", name: "Meta Platforms", price: "—", chg: 0, icon: "MET", color: "from-blue-400 to-blue-700" },
];
const COMMODITIES: Row[] = [
  { sym: "XAU", name: "Gold Spot", price: "—", chg: 0, icon: "XAU", color: "from-amber-300 to-yellow-600" },
  { sym: "XAG", name: "Silver Spot", price: "—", chg: 0, icon: "XAG", color: "from-slate-300 to-slate-500" },
  { sym: "WTI", name: "Crude Oil (WTI)", price: "—", chg: 0, icon: "WTI", color: "from-neutral-500 to-neutral-800" },
];
const FOREX: Row[] = [
  { sym: "EUR", name: "Euro / US Dollar", price: "—", chg: 0, icon: "EUR", color: "from-blue-400 to-indigo-600" },
  { sym: "GBP", name: "Pound / US Dollar", price: "—", chg: 0, icon: "GBP", color: "from-rose-400 to-pink-600" },
  { sym: "USD", name: "US Dollar / Yen", price: "—", chg: 0, icon: "USD", color: "from-emerald-400 to-teal-600" },
];

function Section({ title, rows }: { title: string; rows: Row[] }) {
  const [open, setOpen] = useState(true);
  return (
    <section className="mx-3 mb-3 rounded-2xl bg-card border border-border overflow-hidden">
      <button onClick={() => setOpen((o) => !o)} className="w-full flex items-center justify-between px-4 py-3 text-sm">
        <span className="font-semibold">
          {title} <span className="ml-1 text-muted-foreground text-xs">{rows.length}</span>
        </span>
        <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${open ? "" : "-rotate-90"}`} />
      </button>
      {open ? (
        <ul className="divide-y divide-border">
          {rows.map((r) => (
            <li key={r.sym} className="flex items-center gap-3 px-4 py-3">
              <div className={`h-9 w-9 rounded-full bg-gradient-to-br ${r.color} flex items-center justify-center text-[10px] font-bold text-black/80`}>{r.icon}</div>
              <div className="flex-1 min-w-0">
                <div className="text-sm font-semibold">{r.sym}</div>
                <div className="text-[11px] text-muted-foreground truncate">{r.name}</div>
              </div>
              <div className="text-right">
                <div className="text-sm tabular-nums">{r.price}</div>
                <div className={`text-[11px] tabular-nums ${r.chg > 0 ? "text-bull" : r.chg < 0 ? "text-bear" : "text-muted-foreground"}`}>
                  {r.chg > 0 ? "+" : ""}{r.chg.toFixed(2)}%
                </div>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function MarketPage() {
  return (
    <AppShell
      title="Watchlist"
      subtitle="+ Add List"
      headerRight={
        <button className="h-9 w-9 rounded-full bg-card border border-border flex items-center justify-center">
          <Search className="h-4 w-4" />
        </button>
      }
    >
      <div className="mx-3 mb-4 rounded-2xl border border-border overflow-hidden">
        <div className="p-4 bg-gradient-to-br from-fuchsia-500/20 via-purple-500/15 to-pink-500/20 flex items-center gap-4">
          <div className="h-10 w-10 rounded-full bg-pink-500/25 flex items-center justify-center">
            <Heart className="h-5 w-5 text-pink-300" fill="currentColor" />
          </div>
          <div className="text-sm">
            <div className="font-semibold">Love BIÓTI?</div>
            <div className="text-muted-foreground text-xs">SMC is for everyone — invite your trader friends.</div>
          </div>
        </div>
      </div>

      <Section title="Crypto" rows={CRYPTO} />
      <Section title="Stocks" rows={STOCKS} />
      <Section title="Commodities" rows={COMMODITIES} />
      <Section title="Forex" rows={FOREX} />

      <p className="mx-4 mt-6 text-[10px] text-muted-foreground text-center flex items-center justify-center gap-1">
        <Star className="h-3 w-3" /> Live feeds land in the next release
      </p>
    </AppShell>
  );
}
