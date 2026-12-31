import { useEffect, useMemo, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { RefreshCw, Zap } from "lucide-react";
import { getOhlcvClient } from "@/lib/market/ohlcv-browser";
import { getSymbolUniverse } from "@/lib/market/symbols.functions";
import { getAutoFavorites, setAutoFavorites } from "@/lib/scanner/auto-favorites";
import type { MarketSymbol } from "@/lib/market/symbol-types";
import type { Mode } from "@/lib/smc";
import { CORE_SMC_MIN, WIN_RATE_MIN, type OhlcvFetcher, type ScanMetrics } from "@/lib/scanner/orchestrator";
import { configureScanRunner, runScan, subscribeScanRunner } from "@/lib/scanner/scan-runner";
import type { ActiveSetupRow } from "@/lib/scanner/active-setups";
import { formatPrice } from "@/lib/format-price";
import { getOhlcvDiagnostics, OHLCV_MAX_IN_FLIGHT } from "@/lib/scanner/ohlcv-rate-safe";

function fmt(n: number) {
  return formatPrice(n);
}

function formatTimeAgo(timestamp: number, now: number) {
  const elapsedMs = Math.max(0, now - timestamp);
  const minutes = Math.floor(elapsedMs / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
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
  const fetchOhlcv = getOhlcvClient as unknown as OhlcvFetcher;
  const loadUniverse = useServerFn(getSymbolUniverse);
  const [setups, setSetups] = useState<ActiveSetupRow[]>([]);
  const [scanning, setScanning] = useState(false);
  const [metrics, setMetrics] = useState<ScanMetrics | null>(null);
  const [auto, setAuto] = useState(false);
  const [universe, setUniverse] = useState<MarketSymbol[]>([]);
  const [queueStats, setQueueStats] = useState(() => getOhlcvDiagnostics());
  const [relativeTimeNow, setRelativeTimeNow] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setRelativeTimeNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  // Keep profiling visible in the app; no browser-console inspection is required.
  useEffect(() => {
    const refresh = () => setQueueStats(getOhlcvDiagnostics());
    refresh();
    const id = setInterval(refresh, 1_000);
    return () => clearInterval(id);
  }, []);

  const avgQueueWait = queueStats.requestsStarted
    ? Math.round(queueStats.queueWaitMs / queueStats.requestsStarted)
    : 0;
  const avgProvider = queueStats.requestsCompleted
    ? Math.round(queueStats.providerMs / queueStats.requestsCompleted)
    : 0;
  const timeframeDiagnostics = ["M1", "M5", "M15", "M30", "1H", "4H", "1D"]
    .map((tf) => {
      const stats = queueStats.byTimeframe[tf];
      return {
        timeframe: tf,
        requests: stats?.requests ?? 0,
        avgQueue: stats?.requests ? Math.round(stats.queueWaitMs / stats.requests) : 0,
        avgProvider: stats?.requests ? Math.round(stats.providerMs / stats.requests) : 0,
        failures: stats?.failures ?? 0,
      };
    })
    .filter((stats) => stats.requests > 0);

  // Runner lives outside React: scanning continues while the user navigates away.
  useEffect(() =>
    subscribeScanRunner((s) => {
      setSetups(s.setups);
      setScanning(s.scanning);
      setMetrics(s.metrics);
    }),
  []);

  useEffect(() => {
    void getAutoFavorites().then(setAuto).catch(() => {});
  }, []);

  // Auto mode scans every Bióti pair; manual mode scans only what the user favourited.
  useEffect(() => {
    if (!auto || universe.length > 0) return;
    void (loadUniverse as unknown as () => Promise<{ items: MarketSymbol[] }>)()
      .then((u) => setUniverse(u.items))
      .catch((e) => console.error("[active-execution] universe", e));
  }, [auto, universe.length, loadUniverse]);

  const pairs = useMemo(() => (auto ? universe : favorites), [auto, universe, favorites]);

  useEffect(() => {
    configureScanRunner({ favorites: pairs, mode, volumeMultiplier }, fetchOhlcv);
  }, [pairs, mode, volumeMultiplier, fetchOhlcv]);

  const onToggleAuto = (next: boolean) => {
    setAuto(next);
    void setAutoFavorites(next).catch((e) => console.error("[active-execution] auto", e));
  };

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

      <button
        type="button"
        role="switch"
        aria-checked={auto}
        onClick={() => onToggleAuto(!auto)}
        className="mt-2 flex w-full items-center justify-between rounded-xl border border-border bg-muted/30 px-3 py-2 text-left"
      >
        <span className="text-[11px] font-medium">
          Auto-add all pairs
          <span className="block text-[9px] font-normal text-muted-foreground">
            {auto ? `Scanning all ${universe.length || "…"} pairs` : "Scanning manual favourites only"}
          </span>
        </span>
        <span className={`h-5 w-9 rounded-full p-0.5 transition-colors ${auto ? "bg-primary" : "bg-border"}`}>
          <span className={`block h-4 w-4 rounded-full bg-background transition-transform ${auto ? "translate-x-4" : ""}`} />
        </span>
      </button>

      <p className="mt-1 text-[10px] text-muted-foreground">
        Streams {pairs.length} pair{pairs.length === 1 ? "" : "s"} across all matrices · requires Core SMC {CORE_SMC_MIN}/35 PASS · ≥{WIN_RATE_MIN}% backtest win rate
      </p>
      {metrics && (
        <p className="mt-0.5 text-[9px] tabular-nums text-muted-foreground">
          {metrics.pairsScanned} scanned · {metrics.pairsPerSecond.toFixed(2)} pairs/s · {metrics.apiCalls} API calls · {metrics.errors} errors
          {metrics.timeToFirstSetup != null ? ` · first setup ${(metrics.timeToFirstSetup / 1000).toFixed(1)}s` : ""}
        </p>
      )}
      <details className="mt-2 rounded-lg border border-border/70 bg-muted/20 px-2.5 py-2">
        <summary className="flex cursor-pointer list-none items-center justify-between text-[9px] font-semibold uppercase tracking-wider text-muted-foreground [&::-webkit-details-marker]:hidden">
          <span>Scanner diagnostics</span>
          <span className="flex items-center gap-2">
            <span>{queueStats.inFlight} active · peak {queueStats.maxInFlightObserved}/{OHLCV_MAX_IN_FLIGHT} · {queueStats.queueDepth} queued</span>
            <span aria-hidden="true">▾</span>
          </span>
        </summary>
        <div className="mt-2 border-t border-border/60 pt-2">
        <div className="mt-1 grid grid-cols-3 gap-2 text-[10px] tabular-nums">
          <div><span className="text-muted-foreground">Avg queue</span><div className="font-semibold">{avgQueueWait} ms</div></div>
          <div><span className="text-muted-foreground">Avg provider</span><div className="font-semibold">{avgProvider} ms</div></div>
          <div><span className="text-muted-foreground">Cache reuse</span><div className="font-semibold">{queueStats.cacheHits.toLocaleString()}</div></div>
          <div><span className="text-muted-foreground">Requests</span><div className="font-semibold">{queueStats.requestsCompleted.toLocaleString()}/{queueStats.requestsStarted.toLocaleString()}</div></div>
          <div><span className="text-muted-foreground">Failures</span><div className="font-semibold">{queueStats.requestsFailed}</div></div>
          <div><span className="text-muted-foreground">Max queue</span><div className="font-semibold">{queueStats.maxQueueDepth}</div></div>
          <div><span className="text-muted-foreground">Peak active</span><div className="font-semibold">{queueStats.maxInFlightObserved}/{OHLCV_MAX_IN_FLIGHT}</div></div>
        </div>
        <details className="mt-2 border-t border-border/60 pt-2">
          <summary className="cursor-pointer text-[9px] font-semibold uppercase tracking-wider text-muted-foreground">
            Timeframe breakdown
          </summary>
          <div className="mt-2 space-y-1">
            {timeframeDiagnostics.map((tf) => (
              <div key={tf.timeframe} className="grid grid-cols-[42px_1fr_1fr_36px] gap-2 text-[9px] tabular-nums">
                <span className="font-semibold">{tf.timeframe}</span>
                <span className="text-muted-foreground">Queue {tf.avgQueue} ms</span>
                <span className="text-muted-foreground">Provider {tf.avgProvider} ms</span>
                <span className="text-right text-muted-foreground">{tf.failures} err</span>
              </div>
            ))}
            {timeframeDiagnostics.length === 0 && (
              <p className="text-[9px] text-muted-foreground">Waiting for timeframe requests…</p>
            )}
          </div>
        </details>
        </div>
      </details>

      {pairs.length === 0 && setups.length === 0 ? (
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
            <li key={s.id} className={`rounded-xl border px-3 py-2.5 ${s.phase === "CANCELLED" ? "border-bear/50 bg-bear/5 opacity-80" : s.phase === "PRE_ENTRY" ? "border-warn/50 bg-warn/5" : "border-bull/40 bg-bull/5"}`}>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-semibold">{s.symbol.replace("/", "")}</span>
                  <span className={`text-[10px] font-semibold ${s.direction === "SHORT" ? "text-bear" : "text-bull"}`}>{s.direction}</span>
                  <span className="rounded-full border border-border bg-muted/40 px-2 py-0.5 text-[9px]">{s.ltf}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-[9px] text-muted-foreground" title={new Date(s.at).toLocaleString()}>
                    {formatTimeAgo(s.at, relativeTimeNow)}
                  </span>
                  <span className={`rounded-full px-2 py-0.5 text-[9px] font-semibold uppercase tracking-widest ${s.phase === "CANCELLED" ? "bg-bear/20 text-bear" : s.phase === "PRE_ENTRY" ? "bg-warn/20 text-warn" : "bg-bull/20 text-bull"}`}>
                    {s.phase === "CANCELLED" ? "❌ ⚠️ CANCELLED TRADE" : s.phase === "PRE_ENTRY" ? "Pre-Entry" : "Confirmed"}
                  </span>
                </div>
              </div>
              <div className="mt-1.5 grid grid-cols-4 gap-1 text-[10px] tabular-nums text-muted-foreground">
                <div>Entry<div className="text-foreground">{fmt(s.entry)}</div></div>
                <div>SL<div className="text-bear">{fmt(s.stopLoss)}</div></div>
                <div>TP1<div className="text-foreground">{fmt(s.tp1)}</div></div>
                <div>TP2<div className="text-foreground">{fmt(s.tp2)}</div></div>
              </div>
              <div className="mt-1 flex items-center justify-between text-[10px] text-muted-foreground">
                <span>Matrix {s.matrix} · {s.mode} · 1:{s.rr.toFixed(2)} · WR {s.winRate.toFixed(0)}%</span>
                <span className="text-bull font-semibold">Combined {s.score}/100</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
