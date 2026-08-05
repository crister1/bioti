import { useCallback, useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { RefreshCw, Zap } from "lucide-react";
import { getOhlcv } from "@/lib/market/ohlcv.functions";
import type { MarketSymbol } from "@/lib/market/symbol-types";
import { ALL_MATRICES, closedUpTo, processSMCStream, type Candle, type Mode, type TimeframeMatrix } from "@/lib/smc";

export interface ExecutionSignal {
  key: string;
  symbol: string;
  matrix: string;
  ltf: string;
  direction: string;
  score: number;
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  rr: number;
  at: number;
}

const THRESHOLD = 75;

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
  const fetchOhlcv = useServerFn(getOhlcv);
  const [signals, setSignals] = useState<ExecutionSignal[]>([]);
  const [scanning, setScanning] = useState(false);
  const [lastScan, setLastScan] = useState(0);
  const running = useRef(false);

  const scan = useCallback(async () => {
    if (running.current || favorites.length === 0) {
      if (favorites.length === 0) setSignals([]);
      return;
    }
    running.current = true;
    setScanning(true);
    const found: ExecutionSignal[] = [];
    try {
      for (const asset of favorites) {
        for (const matrix of ALL_MATRICES as TimeframeMatrix[]) {
          try {
            const base = { symbol: asset.symbol, assetType: asset.type, pythSymbol: asset.pythSymbol };
            const [ltf, mtf, htf] = await Promise.all([
              fetchOhlcv({ data: { ...base, timeframe: matrix.ltf, limit: 400 } }),
              fetchOhlcv({ data: { ...base, timeframe: matrix.mtf, limit: 250 } }),
              fetchOhlcv({ data: { ...base, timeframe: matrix.htf, limit: 250 } }),
            ]);
            const now = Date.now();
            const l = (closedUpTo(ltf.candles as Candle[], now) ?? ltf.candles) as Candle[];
            if (l.length < 60) continue;
            const analysis = processSMCStream({
              symbol: asset.symbol,
              matrix,
              mode,
              ltfCandles: l,
              mtfCandles: (closedUpTo(mtf.candles as Candle[], now) ?? mtf.candles) as Candle[],
              htfCandles: (closedUpTo(htf.candles as Candle[], now) ?? htf.candles) as Candle[],
              volumeMultiplier,
            });
            if (analysis.confluence.total >= THRESHOLD) {
              found.push({
                key: `${asset.symbol}|${matrix.name}`,
                symbol: asset.symbol,
                matrix: matrix.name,
                ltf: matrix.ltf,
                direction: analysis.direction,
                score: analysis.confluence.total,
                entry: analysis.entryConservative,
                stopLoss: analysis.stopLoss,
                tp1: analysis.tp1,
                tp2: analysis.tp2,
                rr: analysis.rr.rr,
                at: Date.now(),
              });
            }
          } catch (e) {
            console.error("[active-execution] scan failed", asset.symbol, e);
          }
        }
      }
      // Replacing wholesale drops any setup that fell back below the threshold.
      setSignals(found);
      setLastScan(Date.now());
    } finally {
      running.current = false;
      setScanning(false);
    }
  }, [favorites, fetchOhlcv, mode, volumeMultiplier]);

  useEffect(() => { void scan(); }, [scan]);
  useEffect(() => {
    const id = setInterval(() => { void scan(); }, 60_000);
    return () => clearInterval(id);
  }, [scan]);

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
        Auto-scans {favorites.length} favourite{favorites.length === 1 ? "" : "s"} across all timeframe matrices · confirms at ≥{THRESHOLD} pts
        {lastScan ? ` · last ${new Date(lastScan).toLocaleTimeString()}` : ""}
      </p>

      {favorites.length === 0 ? (
        <div className="mt-3 rounded-xl border border-dashed border-border px-3 py-4 text-center text-[11px] text-muted-foreground">
          Add pairs to favourites to auto-scan for triggered executions.
        </div>
      ) : signals.length === 0 ? (
        <div className="mt-3 rounded-xl border border-dashed border-border px-3 py-4 text-center text-[11px] text-muted-foreground">
          {scanning ? "Scanning favourites…" : "No confirmed executions right now."}
        </div>
      ) : (
        <ul className="mt-3 space-y-2">
          {signals.map((s) => (
            <li key={s.key} className="rounded-xl border border-bull/40 bg-bull/5 px-3 py-2.5">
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
                <span>Matrix {s.matrix} · 1:{s.rr.toFixed(2)}</span>
                <span className="text-bull font-semibold">{s.score}/100</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
