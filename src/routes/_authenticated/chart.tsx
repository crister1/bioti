import { loadBtcCandles, needsBtcFilter, type BTCCandles } from "@/lib/smc/btc-context";
import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/AppShell";
import { SymbolPicker } from "@/components/SymbolPicker";
import type { MarketSymbol } from "@/lib/market/symbol-types";
import { useEffect, useMemo, useRef, useState } from "react";
import { getOhlcvClient } from "@/lib/market/ohlcv-browser";
import { historyLimit } from "@/lib/market/history";
import { ALL_MATRICES, MATRIX_C, formatMatrix } from "@/lib/smc/matrix";
import { processSMCStream } from "@/lib/smc/pipeline";
import { closedUpTo, type BacktestResult } from "@/lib/smc/backtest";
import { ledgerKey, loadLedger, clearLedger, mergeIntoLedger, statsFromTrades } from "@/lib/smc/backtest-cache";
import type { Candle, Mode, TimeframeMatrix } from "@/lib/smc/types";
import { RefreshCw, TrendingUp, TrendingDown } from "lucide-react";
import { runBacktestInWorker } from "@/lib/smc/backtest-worker-client";
import { runCounterfactualStudy } from "@/lib/smc/counterfactual-execution";
import { loadPatternOutcomes, savePatternOutcomes, type PatternScope } from "@/lib/smc/pattern-memory";

export const Route = createFileRoute("/_authenticated/chart")({
  head: () => ({
    meta: [
      { title: "Chart — BIÓTI" },
      { name: "description", content: "Live OHLCV with SMC overlays and 50k-candle backtest engine." },
      { property: "og:title", content: "Chart — BIÓTI" },
      { property: "og:description", content: "Multi-timeframe charts with OB, FVG, entries and backtest engine." },
    ],
  }),
  component: ChartPage,
});

const DEFAULT_ASSET: MarketSymbol = { symbol: "BTC/USDT", type: "crypto", venue: "mexc" };

function ChartPage() {
  const [asset, setAsset] = useState<MarketSymbol>(DEFAULT_ASSET);
  const symbol = asset.symbol;
  const [matrix, setMatrix] = useState<TimeframeMatrix>(MATRIX_C);
  const [mode, setMode] = useState<Mode>("strict");
  const [candles, setCandles] = useState<Candle[]>([]);
  const [mtfCandles, setMtfCandles] = useState<Candle[]>([]);
  const [htfCandles, setHtfCandles] = useState<Candle[]>([]);
  const [source, setSource] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const chartRef = useRef<HTMLDivElement | null>(null);
  const fetchOhlcv = getOhlcvClient;
  const refreshSequence = useRef(0);
  const refreshInFlight = useRef(false);

  const load = async () => {
    // Do not stack REST refreshes when a provider is slower than the 15s cadence.
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    const requestId = ++refreshSequence.current;
    setLoading(true);
    try {
      const base = { symbol, assetType: asset.type, pythSymbol: asset.pythSymbol };
      const [res, mtfRes, htfRes] = await Promise.all([
        // Deep LTF history so the backtester has enough qualified setups to be meaningful.
        fetchOhlcv({ data: { ...base, timeframe: matrix.ltf, limit: historyLimit(matrix.ltf) } }),
        fetchOhlcv({ data: { ...base, timeframe: matrix.mtf, limit: historyLimit(matrix.mtf) } }),
        fetchOhlcv({ data: { ...base, timeframe: matrix.htf, limit: historyLimit(matrix.htf) } }),
      ]);
      if (requestId !== refreshSequence.current) return;
      setCandles(res.candles);
      setMtfCandles(mtfRes.candles);
      setHtfCandles(htfRes.candles);
      setSource(res.source);
    } catch (e) {
      console.error(e);
    } finally {
      if (requestId === refreshSequence.current) setLoading(false);
      if (requestId === refreshSequence.current) refreshInFlight.current = false;
    }
  };

  useEffect(() => {
    refreshSequence.current++;
    refreshInFlight.current = false;
    void load();
    /* eslint-disable-next-line */
  }, [symbol, matrix, asset.type]);

  useEffect(() => {
    const id = setInterval(() => { void load(); }, 15000);
    return () => clearInterval(id);
    // eslint-disable-next-line
  }, [symbol, matrix, asset.type]);

  const [btcCtx, setBtcCtx] = useState<BTCCandles | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    setBtcCtx(undefined);
    if (!needsBtcFilter(symbol, asset.type)) return;
    const run = () => loadBtcCandles(matrix, fetchOhlcv as never, {}).then((b) => { if (alive) setBtcCtx(b); }).catch(() => {});
    void run();
    const id = setInterval(run, 15000);
    return () => { alive = false; clearInterval(id); };
    // eslint-disable-next-line
  }, [symbol, matrix, asset.type]);
  const analysis = useMemo(() => {
    if (!candles.length) return null;
    const now = Date.now();
    // LTF too: the still-forming bar must never feed CHoCH / structure.
    const ltfClosed = closedUpTo(candles, now, matrix.ltf) ?? [];
    const mtfClosed = closedUpTo(mtfCandles, now, matrix.mtf) ?? [];
    const htfClosed = closedUpTo(htfCandles, now, matrix.htf) ?? [];
    if (!ltfClosed.length || !mtfClosed.length || !htfClosed.length) return null;
    const btcMacro = btcCtx ? closedUpTo(btcCtx.macro, now, matrix.htf) : undefined;
    const btcInter = btcCtx ? closedUpTo(btcCtx.inter, now, matrix.mtf) : undefined;
    const btcMicro = btcCtx ? closedUpTo(btcCtx.micro, now, matrix.ltf) : undefined;
    const btc = btcMacro?.length && btcMicro?.length
      ? { macro: btcMacro, inter: btcInter ?? [], micro: btcMicro }
      : undefined;
    const patternScope: PatternScope = { symbol, matrix: matrix.name, mode, source: "BACKTEST" };
    return processSMCStream({
      patternMemory: { scope: patternScope, outcomes: loadPatternOutcomes(patternScope) },
      btc,
      symbol, matrix, mode, ltfCandles: ltfClosed, mtfCandles: mtfClosed, htfCandles: htfClosed,
      assetType: asset.type,
    });
  }, [candles, mtfCandles, htfCandles, symbol, matrix, mode, btcCtx]);

  // Render lightweight-chart
  useEffect(() => {
    if (!chartRef.current || candles.length === 0) return;
    let disposed = false;
    let chart: { remove: () => void } | null = null;
    (async () => {
      const lib = await import("lightweight-charts");
      if (disposed || !chartRef.current) return;
      chartRef.current.innerHTML = "";
      const c = lib.createChart(chartRef.current, {
        width: chartRef.current.clientWidth,
        height: 360,
        layout: { background: { color: "transparent" }, textColor: "#9ca3af", fontFamily: "Inter" },
        grid: { vertLines: { color: "#1f2937" }, horzLines: { color: "#1f2937" } },
        rightPriceScale: { borderColor: "#1f2937" },
        timeScale: { borderColor: "#1f2937", timeVisible: true, secondsVisible: false },
      });
      const series = c.addSeries(lib.CandlestickSeries, {
        upColor: "#10b981", downColor: "#ef4444", borderVisible: false,
        wickUpColor: "#10b981", wickDownColor: "#ef4444",
      });
      series.setData(candles.map((k) => ({
        time: Math.floor(k.ts / 1000) as never,
        open: k.open, high: k.high, low: k.low, close: k.close,
      })));
      if (analysis) {
        series.createPriceLine({ price: analysis.entryConservative, color: "#3b82f6", lineWidth: 1, title: "Entry B" });
        series.createPriceLine({ price: analysis.entryAggressive, color: "#60a5fa", lineWidth: 1, lineStyle: 2, title: "Entry A" });
        series.createPriceLine({ price: analysis.stopLoss, color: "#ef4444", lineWidth: 1, title: "SL" });
        if (Number.isFinite(analysis.tp1)) series.createPriceLine({ price: analysis.tp1, color: "#10b981", lineWidth: 1, lineStyle: 2, title: "TP1" });
        if (Number.isFinite(analysis.tp2)) series.createPriceLine({ price: analysis.tp2, color: "#10b981", lineWidth: 1, title: "TP2" });
        if (analysis.inducement.price) {
          series.createPriceLine({ price: analysis.inducement.price, color: "#eab308", lineWidth: 1, lineStyle: 3, title: "IDM" });
        }
      }
      c.timeScale().fitContent();
      chart = c;
    })();
    return () => { disposed = true; chart?.remove(); };
  }, [candles, analysis]);

  // The backtest is a heavy synchronous sweep — it must NEVER run on every 15s price poll,
  // that is what froze the page. It runs on demand against a snapshot of the current data.
  const [btRunning, setBtRunning] = useState(false);
  const [btResult, setBtResult] = useState<BacktestResult | null>(null);
  const [counterfactualStudy, setCounterfactualStudy] = useState<ReturnType<typeof runCounterfactualStudy> | null>(null);
  const btRunId = useRef(0);
  const btAbortRef = useRef<AbortController | null>(null);
  // Cumulative ledger: every run is merged into localStorage so the sample keeps growing past
  // whatever candle history the exchange can serve in one pull.
  const [cumulative, setCumulative] = useState<BacktestResult | null>(null);
  const [cumulativeAt, setCumulativeAt] = useState<number>(0);

  const currentKey = ledgerKey({ symbol, matrix: matrix.name, mode });

  useEffect(() => {
    const l = loadLedger(currentKey);
    setCumulative(
      l ? statsFromTrades(l.trades, { filteredSetups: l.filteredSetups, noFillSetups: l.noFillSetups, reports: l.reports }) : null,
    );
    setCumulativeAt(l?.updatedAt ?? 0);
  }, [currentKey]);

  const runBacktests = async () => {
    if (!candles.length || btRunning) return;
    const runId = ++btRunId.current;
    setBtRunning(true);
    const snapshot = {
      symbol,
      matrix,
      mode,
      candles,
      mtfCandles,
      htfCandles,
      assetType: asset.type,
      btc: btcCtx,
    };
    const patternScope: PatternScope = { symbol, matrix: matrix.name, mode, source: "BACKTEST" };
    try {
      // Only the selected mode is evaluated. The full candle chronology runs in a Web Worker,
      // leaving scrolling, chart gestures, and the rest of the app responsive.
      const controller = new AbortController();
      btAbortRef.current = controller;
      // Pattern Memory learns from completed Core SMC results; it is never sent as a backtest gate.
      const result = await runBacktestInWorker(snapshot, controller.signal);
      savePatternOutcomes(patternScope, result.patternMemoryEvidence ?? []);
      if (runId !== btRunId.current) return;
      setBtResult(result);
      // Replay this run only against the exact LTF snapshot sent to the worker.
      const noFillReports = result.reports.filter((report) => report.status === "NO_FILL");
      setCounterfactualStudy(runCounterfactualStudy(noFillReports, candles, matrix.ltf === "M1" || matrix.ltf === "M5" || matrix.ltf === "M15"));
      const coverage = { from: candles[0].ts, to: candles[candles.length - 1].ts };
      mergeIntoLedger(currentKey, result, coverage);
      const l = loadLedger(currentKey);
      setCumulative(
        l ? statsFromTrades(l.trades, { filteredSetups: l.filteredSetups, noFillSetups: l.noFillSetups, reports: l.reports }) : null,
      );
      setCumulativeAt(l?.updatedAt ?? 0);
    } catch (e) {
      if (runId === btRunId.current) console.error("[backtest] worker failed", e);
    } finally {
      if (runId === btRunId.current) setBtRunning(false);
      if (btAbortRef.current?.signal.aborted || runId === btRunId.current) btAbortRef.current = null;
    }
  };

  // Any change of symbol, matrix or window invalidates the previous run.
  useEffect(() => {
    btRunId.current++;
    btAbortRef.current?.abort();
    btAbortRef.current = null;
    setBtRunning(false);
    setBtResult(null);
    setCounterfactualStudy(null);
    return () => btAbortRef.current?.abort();
  }, [symbol, matrix, mode]);

  const backtest = btResult;
  const sweptCandles = candles.length;
  const evaluatedCandles = Math.max(0, sweptCandles - 5);
  const evaluatedLabel = `${sweptCandles} provider-native bars loaded · ${evaluatedCandles} cutoffs evaluated · up to 30 days`;
  const tradeReports = backtest?.reports ?? cumulative?.reports ?? [];

  return (
    <AppShell title="Chart" subtitle={source ? `Live via ${source.toUpperCase()}` : "Live OHLCV + backtest"}>
      <div className="px-3 space-y-3">
        {analysis?.counterTrendAllowed ? (
          <div className="rounded-2xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-400">
            Counter-trend unlocked — {analysis.direction}. {analysis.counterTrendReason} Bias source: {analysis.biasTimeframe} MTF.
          </div>
        ) : null}
        <div className="rounded-2xl border border-border bg-card p-3 space-y-2">
          <div className="grid grid-cols-3 gap-2 text-xs">
            <SymbolPicker value={asset} onChange={setAsset} />
            <select className="bg-background border border-border rounded-lg px-2 py-2" value={matrix.name} onChange={(e) => setMatrix(ALL_MATRICES.find((m) => m.name === e.target.value) ?? MATRIX_C)}>
              {ALL_MATRICES.map((m) => <option key={m.name} value={m.name}>{m.label} · {m.ltf}</option>)}
            </select>
            <button onClick={load} disabled={loading} className="bg-primary/10 border border-primary/30 text-primary rounded-lg px-2 py-2 flex items-center justify-center gap-1">
              <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} /> Refresh
            </button>
          </div>
          <div className="text-[10px] text-muted-foreground uppercase tracking-widest">{formatMatrix(matrix)}</div>
          <div ref={chartRef} className="w-full h-[360px] rounded-lg overflow-hidden" />
          {analysis ? (
            <div className="flex items-center gap-2 text-xs">
              {analysis.direction === "LONG" ? <TrendingUp className="h-3.5 w-3.5 text-emerald-400" /> : <TrendingDown className="h-3.5 w-3.5 text-red-400" />}
              <span className={analysis.direction === "LONG" ? "text-emerald-400" : "text-red-400"}>{analysis.direction}</span>
              <span className="text-muted-foreground">· Core SMC {analysis.confluence.modules[0]?.points ?? 0}/35 · {analysis.confluence.triggered ? "PASS" : "FAIL"}</span>
              <span className="text-muted-foreground">· {analysis.fibZone}</span>
              <span className="ml-auto text-muted-foreground">Px {analysis.currentPrice.toFixed(2)}</span>
            </div>
          ) : null}
        </div>

        {analysis ? (
          <div className="rounded-2xl border border-border bg-card p-3">
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground mb-2">Setup Checklist</div>
            <ul className="space-y-1 text-xs">
              {analysis.checklist.map((r) => (
                <li key={r.key} className="flex items-start gap-2">
                  <span className={`mt-1.5 h-1.5 w-1.5 rounded-full ${r.passed ? "bg-emerald-400" : "bg-red-400"}`} />
                  <div className="flex-1">
                    <div className={r.passed ? "" : "text-muted-foreground"}>{r.label}</div>
                    <div className="text-[10px] text-muted-foreground">{r.detail}</div>
                  </div>
                </li>
              ))}
              {/* The other four confluence engines, same as the analysis page. */}
              {analysis.confluence.modules.slice(1).map((m) => (
                <li key={m.key} className="flex items-start gap-2">
                  <span className={`mt-1.5 h-1.5 w-1.5 rounded-full ${m.passed ? "bg-emerald-400" : "bg-red-400"}`} />
                  <div className="flex-1">
                    <div className={m.passed ? "" : "text-muted-foreground"}>
                      {m.label} <span className="text-muted-foreground">({m.points}/{m.max})</span>
                    </div>
                    <div className="text-[10px] text-muted-foreground">{m.detail}</div>
                  </div>
                </li>
              ))}
            </ul>
            <div className="mt-2 border-t border-border pt-2 text-[11px]">
              <span className={analysis.confluence.triggered ? "text-emerald-400" : "text-muted-foreground"}>
                Core SMC {analysis.confluence.modules[0]?.points ?? 0}/35 · {analysis.confluence.triggered ? "PASS" : "FAIL"} · Combined {analysis.confluence.total}/100
              </span>
            </div>
          </div>
        ) : null}

        <div className="rounded-2xl border border-border bg-card p-3">
          <div className="flex items-center justify-between mb-2">
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground">Backtest</div>
            <div className="flex items-center gap-2 text-xs">
              <span className="text-muted-foreground">{candles.length.toLocaleString()} native bars · 30-day maximum</span>
              <div className="flex rounded border border-border overflow-hidden">
                <button onClick={() => setMode("strict")} className={`px-2 py-0.5 ${mode === "strict" ? "bg-primary/20 text-primary" : "text-muted-foreground"}`}>Strict</button>
                <button onClick={() => setMode("frequency")} className={`px-2 py-0.5 ${mode === "frequency" ? "bg-primary/20 text-primary" : "text-muted-foreground"}`}>Freq</button>
              </div>
              <button
                onClick={runBacktests}
                disabled={btRunning || candles.length === 0}
                className="rounded border border-primary/30 bg-primary/10 px-2 py-0.5 text-primary disabled:opacity-50"
              >
                {btRunning ? "Running…" : btResult ? "Re-run" : "Run"}
              </button>
            </div>
          </div>
          {btRunning ? (
            <p className="text-xs text-muted-foreground">Sweeping {candles.length.toLocaleString()} candles…</p>
          ) : backtest ? (
            <>
              <div className="grid grid-cols-4 gap-2 text-center text-xs">
                <Stat label="Trades" value={String(backtest.totalTrades)} />
                <Stat label="Win %" value={backtest.winRate.toFixed(1)} accent={backtest.winRate >= 60 ? "green" : "red"} />
                <Stat label="PF" value={isFinite(backtest.profitFactor) ? backtest.profitFactor.toFixed(2) : "∞"} />
                <Stat label="Avg R" value={backtest.avgR.toFixed(2)} accent={backtest.avgR >= 0 ? "green" : "red"} />
              </div>
              <div className="mt-2 grid grid-cols-3 gap-2 text-center text-xs">
                <Stat label="SL hits" value={String(backtest.slHits)} accent="red" />
                <Stat label="TP1 hits" value={String(backtest.tp1Hits)} accent="green" />
                <Stat label="TP2 hits" value={String(backtest.tp2Hits)} accent="green" />
                <Stat label="No fill" value={String(backtest.noFillSetups)} />
              </div>
              <p className="mt-2 text-[10px] text-muted-foreground">
                {evaluatedLabel} · {backtest.signalsScored} scored → {backtest.qualifiedSignals} at ≥35 on a valid POI →{" "}
                {backtest.filteredSetups} post-qualification filtered → {backtest.duplicateSetupsSkipped ?? 0} duplicate POI signals suppressed →{" "}
                {backtest.busySkips ?? 0} skipped while an order/position was active → {backtest.noFillSetups} never filled → {backtest.totalTrades} resolved trades → {backtest.openPositionsAtEnd ?? 0} still open at end.
              </p>
              <p className="mt-1 text-[10px] text-muted-foreground">
                OB mean-threshold limit entry only (no market fills) · one position at a time · TP1 touched on{" "}
                {backtest.tp1Touches} trade(s) · a candle spanning SL and TP is resolved as SL first.
              </p>
              <details className="mt-3 rounded-lg border border-border">
                <summary className="cursor-pointer select-none px-3 py-2 text-xs font-semibold">
                  Institutional rejection diagnostics · {Object.values(backtest.institutionalRejections ?? {}).reduce((sum, count) => sum + count, 0)} rejected evaluations
                </summary>
                <div className="space-y-1 border-t border-border px-3 py-2">
                  {Object.entries(backtest.institutionalRejections ?? {})
                    .sort((a, b) => b[1] - a[1])
                    .map(([reason, count]) => (
                      <div key={reason} className="flex items-start justify-between gap-3 text-[10px]">
                        <span className="min-w-0 text-muted-foreground">{reason}</span>
                        <span className="shrink-0 font-semibold tabular-nums">{count}</span>
                      </div>
                    ))}
                  {Object.keys(backtest.institutionalRejections ?? {}).length === 0 ? (
                    <p className="text-[10px] text-muted-foreground">No institutional rejection reasons were recorded for this run.</p>
                  ) : null}
                  <p className="pt-1 text-[9px] text-muted-foreground">
                    Counts show the first (primary) institutional rejection reason per scored candle, not every failed condition.
                  </p>
                </div>
              </details>
              <details className="mt-2 rounded-lg border border-border">
                <summary className="cursor-pointer select-none px-3 py-2 text-xs font-semibold">
                  All failed institutional conditions · {Object.values(backtest.institutionalRejectionConditions ?? {}).reduce((sum, count) => sum + count, 0)} condition failures
                </summary>
                <div className="space-y-1 border-t border-border px-3 py-2">
                  {Object.entries(backtest.institutionalRejectionConditions ?? {})
                    .sort((a, b) => b[1] - a[1])
                    .map(([reason, count]) => (
                      <div key={reason} className="flex items-start justify-between gap-3 text-[10px]">
                        <span className="min-w-0 text-muted-foreground">{reason}</span>
                        <span className="shrink-0 font-semibold tabular-nums">{count}</span>
                      </div>
                    ))}
                  <p className="pt-1 text-[9px] text-muted-foreground">
                    A single evaluation can fail multiple conditions, so these totals can exceed rejected evaluations.
                  </p>
                </div>
              </details>

            </>
          ) : (
            <p className="text-xs text-muted-foreground">
              {candles.length === 0 ? "Waiting for provider-native candles." : "Press Run to evaluate the complete available 30-day provider-native history."}
            </p>
          )}
          {counterfactualStudy ? (
            <div className="mt-3 rounded-lg border border-border p-2 text-[11px]">
              <div className="text-[9px] uppercase tracking-widest text-muted-foreground mb-2">Counterfactual execution study · this run only</div>
              <div className="mb-2 text-muted-foreground">
                {counterfactualStudy.tp2BeforeEntryCount} TP2-before-entry setups · adaptive limit and next-candle market replay.
                Default research costs: 3 bps spread + slippage and 0.05% fee per side. Not venue-calibrated.
              </div>
              {(["ADAPTIVE_LIMIT", "NEXT_CANDLE_MARKET"] as const).map((model) => {
                const s = counterfactualStudy.tp2BeforeEntry[model];
                return (
                  <div key={model} className="mb-2 rounded border border-border p-2">
                    <div className="font-semibold">{model === "ADAPTIVE_LIMIT" ? "Adaptive limit" : "Next-candle market"}</div>
                    <div>{s.filled} resolved fills · {s.tp2} TP2 · {s.tp1} TP1 · {s.sl} SL · {s.noFill} no fill · {s.invalidRr} invalid R:R</div>
                    <div>{s.winRate.toFixed(1)}% win rate · {s.averageNetR.toFixed(2)} average net R · PF {Number.isFinite(s.profitFactor) ? s.profitFactor.toFixed(2) : "∞"}</div>
                  </div>
                );
              })}
              <div className="text-muted-foreground">Original limit: {counterfactualStudy.tp2BeforeEntry.ORIGINAL_LIMIT.noFill} remained unfilled by definition. Historical counterfactuals only; not live execution claims.</div>
            </div>
          ) : null}
          {!btRunning && !backtest && candles.length > 0 ? (
            <p className="mt-1 text-[10px] text-muted-foreground">{evaluatedLabel} · {candles.length} provider-native candles fetched.</p>
          ) : null}
              <details className="mt-3 rounded-lg border border-border">
                <summary className="cursor-pointer select-none px-3 py-2 text-xs font-semibold">
                  Trade reports ({tradeReports.length}) · {tradeReports.filter((r) => r.status === "FILLED").length} filled · {tradeReports.filter((r) => r.status === "NO_FILL").length} no fill
                </summary>
                <div className="space-y-2 border-t border-border p-2">
                  {tradeReports.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground">No qualified setups to report.</p>
                  ) : tradeReports.map((report, index) => {
                    const filled = report.status === "FILLED";
                    const item = filled ? report.trade : report;
                    const reportTs = filled ? report.trade.ts : report.ts;
                    return (
                      <article key={`${reportTs}-${item.direction}-${index}`} className="rounded-md border border-border p-2 text-[11px]">
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <span className="font-semibold">
                            #{index + 1} · {item.direction} · {filled ? report.trade.outcome : "NO FILL"}
                          </span>
                          <span className="text-muted-foreground">{new Date(reportTs).toLocaleString()}</span>
                        </div>
                        <div className="grid grid-cols-2 gap-x-3 gap-y-1">
                          <span className="text-muted-foreground">Confluence score</span>
                          <span className="text-right font-semibold tabular-nums">{item.confluenceScore ?? "N/A"}/100</span>
                          <span className="col-span-2 mt-1 text-muted-foreground">Confluence breakdown</span>
                          <div className="col-span-2 flex flex-wrap gap-x-3 gap-y-1">
                            {(item.confluenceModules ?? []).map((module) => (
                              <span key={module.key} className={module.passed ? "text-emerald-400" : "text-muted-foreground"}>
                                {module.key.replaceAll("_", " ")} {module.points}/{module.max}
                              </span>
                            ))}
                          </div>
                          <span className="text-muted-foreground">OB setup used</span>
                          <span className="text-right font-medium">{item.setupModel === "SETUP_1_INDUCED_OB" ? "Setup 1 · Induced OB" : item.setupModel === "SETUP_2_LIQUIDITY_RAID" ? "Setup 2 · Liquidity Raid" : "Unknown (legacy report)"}</span>
                          <span className="text-muted-foreground">POI type</span>
                          <span className="text-right font-medium">{item.poiType}</span>
                                        <span className="text-muted-foreground">POI Fib position (POI midpoint in HTF range)</span>
                          <span className="text-right font-mono">{item.extremePoiFibPercent == null ? "N/A" : `${item.extremePoiFibPercent.toFixed(2)}%`}</span>
                          <span className="text-muted-foreground">Entry Fib position (actual OB mean entry)</span>
                          <span className="text-right font-mono">{item.entryFibPercent == null ? "N/A" : `${item.entryFibPercent.toFixed(2)}%`}</span>
                          <span className="text-muted-foreground">Entry PD zone / directional qualification</span>
                          <span className={`text-right font-medium ${item.entryPdQualified === true ? "text-emerald-400" : item.entryPdQualified === false ? "text-red-400" : "text-muted-foreground"}`}>{item.entryPdZone ?? "UNAVAILABLE"} · {item.entryPdQualified == null ? "N/A" : item.entryPdQualified ? "QUALIFIED" : "NOT QUALIFIED"}</span>
                          <span className="text-muted-foreground">Extreme POI PD range (HTF protected → external)</span>
                          <span className="text-right font-mono">{item.extremePoiPdRange ? `${item.extremePoiPdRange.low.toPrecision(8)} – ${item.extremePoiPdRange.high.toPrecision(8)}` : "N/A"}</span>
                          <span className="text-muted-foreground">Extreme POI equilibrium (50%)</span>
                          <span className="text-right font-mono">{item.extremePoiPdRange ? item.extremePoiPdRange.equilibrium.toPrecision(8) : "N/A"}</span>
                          <span className="text-muted-foreground">Extreme POI PD result</span>
                          <span className={`text-right font-semibold ${item.htfPdResult === "WIN" ? "text-emerald-400" : item.htfPdResult === "LOSS" || item.htfPdResult === "NOT QUALIFIED" ? "text-red-400" : "text-muted-foreground"}`}>{item.htfPdResult ?? "N/A"}</span>
                          <span className="text-muted-foreground">POI zone (high / low)</span>
                          <span className="text-right font-mono">{item.poiHigh.toPrecision(8)} / {item.poiLow.toPrecision(8)}</span>
                          <span className="text-muted-foreground">LTF confirmation</span>
                          <span className="text-right font-medium">{item.ltfConfirmation}</span>
                          <span className="text-muted-foreground">OB entry</span>
                          <span className="text-right font-mono">{item.entry.toPrecision(8)}</span>
                          <span className="text-muted-foreground">Closest price without OB touch</span>
                          <span className="text-right font-mono">{item.closestMissPrice == null ? "Not recorded" : item.closestMissPrice.toPrecision(8)}</span>
                          <span className="text-muted-foreground">Distance from OB entry</span>
                          <span className="text-right font-mono">{item.closestMissDistance == null ? "—" : item.closestMissDistance.toPrecision(8)}</span>
                          {report.status === "NO_FILL" && (
                            <>
                              <span className="text-muted-foreground">Closest miss distance (% / R)</span>
                              <span className="text-right font-mono">{report.closestMissDistancePct == null ? "—" : `${report.closestMissDistancePct.toFixed(3)}% / ${report.closestMissDistanceR?.toFixed(3) ?? "—"}R`}</span>
                              <span className="text-muted-foreground">Approach side</span>
                              <span className="text-right font-medium">{report.closestMissApproach.replace("_", " ")}</span>
                            </>
                          )}
                          <span className="text-muted-foreground">Closest approach time</span>
                          <span className="text-right">{item.closestMissTs == null ? "—" : new Date(item.closestMissTs).toLocaleString()}</span>
                          {filled ? (
                            <>
                              <span className="text-muted-foreground">Exit / reason / net R</span>
                              <span className="text-right font-mono">{report.status === "FILLED" ? `${report.trade.exit.toPrecision(8)} · ${report.trade.exitReason} · ${report.trade.r.toFixed(2)}R` : ""}</span>
                            </>
                          ) : (
                            <>
                              <span className="text-muted-foreground">No-fill reason</span>
                              <span className="text-right font-medium">{report.status === "NO_FILL" ? report.noFillReason : ""}</span>
                            </>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              </details>
          {cumulative && cumulative.totalTrades > 0 ? (
            <div className="mt-3 rounded-lg border border-border p-2 text-[11px]">
              <div className="flex items-center justify-between">
                <span className="text-[9px] uppercase tracking-widest text-muted-foreground">
                  Cached ledger · {mode}
                </span>
                <button
                  onClick={() => {
                    clearLedger(currentKey);
                    setCumulative(null);
                    setCumulativeAt(0);
                  }}
                  className="text-[10px] text-muted-foreground underline"
                >
                  Clear
                </button>
              </div>
              <div>
                {cumulative.totalTrades} trades · {cumulative.winRate.toFixed(1)}% WR ·{" "}
                {isFinite(cumulative.profitFactor) ? cumulative.profitFactor.toFixed(2) : "∞"} PF ·{" "}
                {cumulative.avgR.toFixed(2)} avg R
              </div>
              <div className="text-muted-foreground">
                Accumulated across runs{cumulativeAt ? ` · last ${new Date(cumulativeAt).toLocaleString()}` : ""} — beats the exchange history cap.
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </AppShell>
  );
}

function Stat({ label, value, accent }: { label: string; value: string; accent?: "green" | "red" }) {
  const color = accent === "green" ? "text-emerald-400" : accent === "red" ? "text-red-400" : "";
  return (
    <div className="border border-border rounded-lg p-2">
      <div className="text-[9px] uppercase tracking-widest text-muted-foreground">{label}</div>
      <div className={`font-semibold ${color}`}>{value}</div>
    </div>
  );
}