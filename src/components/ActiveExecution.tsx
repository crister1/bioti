import { useCallback, useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { RefreshCw, Zap } from "lucide-react";
import { getOhlcv } from "@/lib/market/ohlcv.functions";
import type { MarketSymbol } from "@/lib/market/symbol-types";
import { closedUpTo, processSMCStream, ALL_MATRICES, type Candle, type Mode, type TimeframeMatrix } from "@/lib/smc";
import { scanUniverse, CONFLUENCE_MIN, WIN_RATE_MIN, type OhlcvFetcher, type ScanMetrics } from "@/lib/scanner/orchestrator";
import {
  listActiveSetups,
  persistActiveSetup,
  removeActiveSetup,
  updateSetupScore,
  type ActiveSetupRow,
} from "@/lib/scanner/active-setups";

function fmt(n: number) {
  if (!Number.isFinite(n) || n === 0) return "—";
  return n >= 1000 ? n.toLocaleString(undefined, { maximumFractionDigits: 2 }) : n.toFixed(4);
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
  const running = useRef(false);

  // Persisted setups survive refresh / navigation / new scans.
  useEffect(() => {
    void listActiveSetups().then(setSetups).catch((e) => console.error("[active-execution] load", e));
  }, []);

  const scan = useCallback(async () => {
    if (running.current || favorites.length === 0) return;
    running.current = true;
    setScanning(true);
    try {
      for await (const ev of scanUniverse({ pairs: favorites, mode, volumeMultiplier, fetchOhlcv })) {
        setMetrics(ev.metrics);
        if (ev.type !== "setup") continue;
        // Emit immediately: persist and render the moment it clears the backtest gate.
        try {
          const row = await persistActiveSetup(ev.setup);
          if (row) setSetups((prev) => [row, ...prev.filter((p) => p.setupKey !== row.setupKey)]);
        } catch (e) {
          console.error("[active-execution] persist", e);
        }
      }
    } finally {
      running.current = false;
      setScanning(false);
    }
  }, [favorites, fetchOhlcv, mode, volumeMultiplier]);

  // Real-time confluence monitoring of persisted setups — removal only below 75.
  const monitor = useCallback(async () => {
    const current = await listActiveSetups().catch(() => null);
    if (!current) return;
    for (const s of current) {
      const matrix = (ALL_MATRICES as TimeframeMatrix[]).find((m) => m.name === s.matrix);
      if (!matrix) continue;
      try {
        const base = { symbol: s.symbol, assetType: s.assetType, pythSymbol: s.pythSymbol };
        const [ltf, mtf, htf] = await Promise.all([
          fetchOhlcv({ data: { ...base, timeframe: matrix.ltf, limit: 400 } }),
          fetchOhlcv({ data: { ...base, timeframe: matrix.mtf, limit: 250 } }),
          fetchOhlcv({ data: { ...base, timeframe: matrix.htf, limit: 250 } }),
        ]);
        const now = Date.now();
        const l = (closedUpTo(ltf.candles, now) ?? ltf.candles) as Candle[];
        if (l.length < 60) continue;
        const analysis = processSMCStream({
          symbol: s.symbol,
          matrix,
          mode: s.mode,
          ltfCandles: l,
          mtfCandles: (closedUpTo(mtf.candles, now) ?? mtf.candles) as Candle[],
          htfCandles: (closedUpTo(htf.candles, now) ?? htf.candles) as Candle[],
          volumeMultiplier,
        });
        const score = analysis.confluence.total;
        if (score < CONFLUENCE_MIN) {
          await removeActiveSetup(s.id);
          setSetups((prev) => prev.filter((p) => p.id !== s.id));
        } else if (score !== s.score) {
          await updateSetupScore(s.id, score);
          setSetups((prev) => prev.map((p) => (p.id === s.id ? { ...p, score } : p)));
        }
      } catch (e) {
        console.error("[active-execution] monitor", s.symbol, e);
      }
    }
  }, [fetchOhlcv, volumeMultiplier]);

  useEffect(() => { void scan(); }, [scan]);
  useEffect(() => {
    const id = setInterval(() => { void scan(); void monitor(); }, 60_000);
    return () => clearInterval(id);
  }, [scan, monitor]);

  return (
    <div className="mx-3 mb-3 rounded-2xl border border-border bg-card p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Zap className="h-4 w-4 text-primary" />
          <span className="text-sm font-semibold">Active Execution</span>
        </div>
        <button onClick={() => void scan()} aria-label="Rescan favourites" className="h-8 w-8 rounded-full border border-border flex items-center justify-center">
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
