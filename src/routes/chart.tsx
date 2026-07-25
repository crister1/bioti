import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/AppShell";
import { LineChart } from "lucide-react";

export const Route = createFileRoute("/chart")({
  head: () => ({
    meta: [
      { title: "Chart — BIÓTI" },
      { name: "description", content: "Lightweight Charts with SMC overlays and backtesting engine." },
      { property: "og:title", content: "Chart — BIÓTI" },
      { property: "og:description", content: "Multi-timeframe charts with OB, FVG, entries and backtest engine." },
    ],
  }),
  component: ChartPage,
});

function ChartPage() {
  return (
    <AppShell title="Chart" subtitle="Lightweight charts + backtest engine">
      <div className="mx-3 rounded-2xl border border-border bg-card p-6 text-center">
        <div className="mx-auto h-14 w-14 rounded-full bg-primary/10 flex items-center justify-center mb-3">
          <LineChart className="h-6 w-6 text-primary" />
        </div>
        <div className="font-semibold">Chart engine — shipping in Phase 2</div>
        <p className="text-xs text-muted-foreground mt-1">
          TradingView Lightweight Charts with OB / FVG / entries / SL / TP overlays, plus the 50k-candle backtester with strict vs frequency comparison, lands in the next update.
        </p>
      </div>
    </AppShell>
  );
}