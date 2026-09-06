import { useEffect, useMemo, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { RefreshCw, Zap } from "lucide-react";
import { getOhlcv } from "@/lib/market/ohlcv.functions";
import { getSymbolUniverse } from "@/lib/market/symbols.functions";
import { getAutoFavorites, setAutoFavorites } from "@/lib/scanner/auto-favorites";
import type { MarketSymbol } from "@/lib/market/symbol-types";
import type { Mode } from "@/lib/smc";
import { CONFLUENCE_MIN, WIN_RATE_MIN, type OhlcvFetcher, type ScanMetrics } from "@/lib/scanner/orchestrator";
import { configureScanRunner, runScan, subscribeScanRunner } from "@/lib/scanner/scan-runner";
import type { ActiveSetupRow } from "@/lib/scanner/active-setups";
import { formatPrice } from "@/lib/format-price";

function fmt(n: number) {
  return formatPrice(n);
}

export function ActiveExecution({
  favorites,
  mode,
  volumeMultiplier,
}: {
  favorites: MarketSymbol[];
  mode: Mode;
  volumeMultiplier: number;
}) {
  const fetchOhlcv = useServerFn(getOhlcv) as unknown as OhlcvFetcher;
  const [setups, setSetups] = useState<ActiveSetupRow[]>([]);
  const [scanning, setScanning] = useState(false);
  const [metrics, setMetrics] = useState<ScanMetrics | null>(null);

  // Runner lives outside React: scanning continues while the user navigates away.
  useEffect(() =>
    subscribeScanRunner((s) => {
      setSetups(s.setups);
      setScanning(s.scanning);
      setMetrics(s.metrics);
    }),
  []);

  useEffect(() => {
    configureScanRunner({ favorites, mode, volumeMultiplier }, fetchOhlcv);
  }, [favorites, mode, volumeMultiplier, fetchOhlcv]);


  return (
    <div className="mx-3 mb-3 rounded-2xl border border-border bg-card p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Zap className="h-4 w-4 text-primary" />
          <span className="text-sm font-semibold">Active Execution</span>
        </div>
        <button onClick={() => void runScan()} aria-label="Rescan favourites" className="h-8 w-8 rounded-full border border-border flex items-center justify-center">
          <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} />
        </button>
      </div>
      <p className="mt-1 text-[10px] text-muted-foreground">
        Streams {favorites.length} favourite{favorites.length === 1 ? "" : "s"} across all matrices · confirms at ≥{CONFLUENCE_MIN} pts with ≥{WIN_RATE_MIN}% backtest win rate
      </p>
      {metrics && (
        <p className="mt-0.5 text-[9px] tabular-nums text-muted-foreground">
          {metrics.pairsScanned} scanned · {metrics.pairsPerSecond.toFixed(2)} pairs/s · {metrics.apiCalls} API calls · {metrics.errors} errors
          {metrics.timeToFirstSetup != null ? ` · first setup ${(metrics.timeToFirstSetup / 1000).toFixed(1)}s` : ""}
        </p>
      )}

      {favorites.length === 0 && setups.length === 0 ? (
        <div className="mt-3 rounded-xl border border-dashed border-border px-3 py-4 text-center text-[11px] text-muted-foreground">
          Add pairs to favourites to auto-scan for triggered executions.
        </div>
      ) : setups.length === 0 ? (
        <div className="mt-3 rounded-xl border border-dashed border-border px-3 py-4 text-center text-[11px] text-muted-foreground">
          {scanning ? "Streaming scan…" : "No confirmed executions right now."}
        </div>
      ) : (
        <ul className="mt-3 space-y-2">
          {setups.map((s) => (
            <li key={s.id} className="rounded-xl border border-bull/40 bg-bull/5 px-3 py-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-semibold">{s.symbol.replace("/", "")}</span>
                  <span className={`text-[10px] font-semibold ${s.direction === "SHORT" ? "text-bear" : "text-bull"}`}>{s.direction}</span>
                  <span className="rounded-full border border-border bg-muted/40 px-2 py-0.5 text-[9px]">{s.ltf}</span>
                </div>
                <span className="rounded-full bg-bull/20 px-2 py-0.5 text-[9px] font-semibold uppercase tracking-widest text-bull">Confirmed</span>
              </div>
              <div className="mt-1.5 grid grid-cols-4 gap-1 text-[10px] tabular-nums text-muted-foreground">
                <div>Entry<div className="text-foreground">{fmt(s.entry)}</div></div>
                <div>SL<div className="text-bear">{fmt(s.stopLoss)}</div></div>
                <div>TP1<div className="text-foreground">{fmt(s.tp1)}</div></div>
                <div>TP2<div className="text-foreground">{fmt(s.tp2)}</div></div>
              </div>
              <div className="mt-1 flex items-center justify-between text-[10px] text-muted-foreground">
                <span>Matrix {s.matrix} · {s.mode} · 1:{s.rr.toFixed(2)} · WR {s.winRate.toFixed(0)}%</span>
                <span className="text-bull font-semibold">{s.score}/100</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
