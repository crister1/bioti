import { loadBtcCandles, needsBtcFilter, type BTCCandles } from "@/lib/smc/btc-context";
import { alignNativeBacktestHistory } from "@/lib/smc/backtest-history";
import { buildBacktestSnapshotId, buildControlledComparisonReport, type ControlledComparisonReport } from "@/lib/smc/backtest-comparison";
import { validateBacktestProviderStreams } from "@/lib/smc/backtest-provider";
import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/AppShell";
import { SymbolPicker } from "@/components/SymbolPicker";
import type { MarketSymbol } from "@/lib/market/symbol-types";
import { useEffect, useMemo, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { getOhlcv } from "@/lib/market/ohlcv.functions";
import {
  ALL_MATRICES,
  MATRIX_C,
  formatMatrix,
  processSMCStream,
  runBacktest,
  closedUpTo,
  ledgerKey,
  loadLedger,
  clearLedger,
  mergeIntoLedger,
  statsFromTrades,
  estimateEmpiricalWinProbability,
  type Candle,
  type Mode,
  type TimeframeMatrix,
} from "@/lib/smc";
import { RefreshCw, TrendingUp, TrendingDown } from "lucide-react";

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
type ChartTimeframe = "M5" | "M15" | "M30" | "1H" | "4H" | "1D";
const CHART_TIMEFRAMES: { value: ChartTimeframe; label: string }[] = [
  { value: "M5", label: "5m" },
  { value: "M15", label: "15m" },
  { value: "M30", label: "30m" },
  { value: "1H", label: "1h" },
  { value: "4H", label: "4h" },
  { value: "1D", label: "1D" },
];

function sameCandleSeries(a: Candle[], b: Candle[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    if (left.ts !== right.ts || left.open !== right.open || left.high !== right.high ||
      left.low !== right.low || left.close !== right.close || left.volume !== right.volume) return false;
  }
  return true;
}

function ChartPage() {
  const [asset, setAsset] = useState<MarketSymbol>(DEFAULT_ASSET);
  const symbol = asset.symbol;
  const [matrix, setMatrix] = useState<TimeframeMatrix>(MATRIX_C);
  // Display timeframe is independent from the selected strategy matrix.
  const [chartTimeframe, setChartTimeframe] = useState<ChartTimeframe>("4H");
  const [chartCandles, setChartCandles] = useState<Candle[]>([]);
  const [chartSource, setChartSource] = useState<string>("");
  const [mode, setMode] = useState<Mode>("strict");
  const [requireMtfAlignment, setRequireMtfAlignment] = useState(false);
  const [requireHtfAlignment, setRequireHtfAlignment] = useState(false);
  const [candles, setCandles] = useState<Candle[]>([]);
  const [mtfCandles, setMtfCandles] = useState<Candle[]>([]);
  const [htfCandles, setHtfCandles] = useState<Candle[]>([]);
  const [source, setSource] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [lastUpdate, setLastUpdate] = useState<number>(0);
  const [btRunning, setBtRunning] = useState(false);
  const exclusiveRef = useRef(false);
  const liveLoadingRef = useRef(false);
  const btcLoadPromiseRef = useRef<Promise<BTCCandles | undefined> | null>(null);
  const chartRef = useRef<HTMLDivElement | null>(null);
  const fetchOhlcv = useServerFn(getOhlcv);

  const load = async () => {
    // Backtest owns the provider while it is active; suppress live/manual refreshes.
    if (exclusiveRef.current || liveLoadingRef.current) return;
    liveLoadingRef.current = true;
    setLoading(true);
    try {
      const base = { symbol, assetType: asset.type, pythSymbol: asset.pythSymbol };
      // Match Analysis exactly: same native timeframe limits and concurrent stream snapshot.
      const [res, mtfRes, htfRes] = await Promise.all([
        fetchOhlcv({ data: { ...base, timeframe: matrix.ltf, limit: 3000 } }),
        fetchOhlcv({ data: { ...base, timeframe: matrix.mtf, limit: 1000 } }),
        fetchOhlcv({ data: { ...base, timeframe: matrix.htf, limit: 2000 } }),
      ]);
      setCandles((previous) => sameCandleSeries(previous, res.candles) ? previous : res.candles);
      setMtfCandles((previous) => sameCandleSeries(previous, mtfRes.candles) ? previous : mtfRes.candles);
      setHtfCandles((previous) => sameCandleSeries(previous, htfRes.candles) ? previous : htfRes.candles);
      setSource(res.source);

      // Reuse a matrix stream when it already matches the requested chart TF;
      // otherwise fetch native candles for the display timeframe only.
      const matchingStream = chartTimeframe === matrix.ltf
        ? res
        : chartTimeframe === matrix.mtf
          ? mtfRes
          : chartTimeframe === matrix.htf
            ? htfRes
            : null;
      const displayRes = matchingStream ?? await fetchOhlcv({
        data: { ...base, timeframe: chartTimeframe, limit: 2000 },
      });
      setChartCandles((previous) => sameCandleSeries(previous, displayRes.candles) ? previous : displayRes.candles);
      setChartSource(displayRes.source);
      setLastUpdate(Date.now());
    } catch (e) {
      console.error(e);
    } finally {
      liveLoadingRef.current = false;
      setLoading(false);
    }
  };

  useEffect(() => { void load(); /* eslint-disable-next-line */ }, [symbol, matrix, asset.type, chartTimeframe]);

  useEffect(() => {
    const id = setInterval(() => { void load(); }, 15000);
    return () => clearInterval(id);
    // eslint-disable-next-line
  }, [symbol, matrix, asset.type, chartTimeframe]);

  const [btcCtx, setBtcCtx] = useState<BTCCandles | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    setBtcCtx(undefined);
    if (!needsBtcFilter(symbol, asset.type)) return;
    const run = () => {
      if (!alive || exclusiveRef.current || btcLoadPromiseRef.current) return;
      const pending = loadBtcCandles(matrix, fetchOhlcv as never, { micro: 3000, inter: 1000, macro: 500 });
      btcLoadPromiseRef.current = pending;
      void pending.then((b) => { if (alive && b) setBtcCtx((previous) => previous && sameCandleSeries(previous.micro, b.micro) && sameCandleSeries(previous.inter, b.inter) && sameCandleSeries(previous.macro, b.macro) && previous.source === b.source ? previous : b); }).catch(() => {}).finally(() => {
        if (btcLoadPromiseRef.current === pending) btcLoadPromiseRef.current = null;
      });
    };
    void run();
    const id = setInterval(run, 15000);
    return () => { alive = false; clearInterval(id); };
    // eslint-disable-next-line
  }, [symbol, matrix, asset.type]);
  const analysis = useMemo(() => {
    if (candles.length < 60) return null;
    const now = Date.now();
    // LTF too: the still-forming bar must never feed CHoCH / structure.
    const ltfClosed = closedUpTo(candles, now) ?? candles;
    const mtfClosed = closedUpTo(mtfCandles, now) ?? mtfCandles;
    const htfClosed = closedUpTo(htfCandles, now) ?? htfCandles;
    return processSMCStream({
      btc: btcCtx ? { macro: closedUpTo(btcCtx.macro, now) ?? btcCtx.macro, inter: closedUpTo(btcCtx.inter, now) ?? btcCtx.inter, micro: closedUpTo(btcCtx.micro, now) ?? btcCtx.micro } : undefined,
      symbol, matrix, mode, ltfCandles: ltfClosed, mtfCandles: mtfClosed, htfCandles: htfClosed,
      assetType: asset.type,
      requireMtfAlignment,
      requireHtfAlignment,
    });
  }, [candles, mtfCandles, htfCandles, symbol, matrix, mode, btcCtx, requireMtfAlignment, requireHtfAlignment]);

  // Render lightweight-chart. Dealing-range bands are kept in price-coordinate
  // space and refreshed whenever the chart's visible scale or dimensions change.
  useEffect(() => {
    if (!chartRef.current || chartCandles.length === 0) return;
    let disposed = false;
    let chart: { remove: () => void } | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let rangeLayer: HTMLDivElement | null = null;
    let frame = 0;
    const cleanups: (() => void)[] = [];

    (async () => {
      const lib = await import("lightweight-charts");
      if (disposed || !chartRef.current) return;
      const container = chartRef.current;
      container.innerHTML = "";
      const c = lib.createChart(container, {
        width: container.clientWidth,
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
      series.setData(chartCandles.slice(-2000).map((k) => ({
        time: Math.floor(k.ts / 1000) as never,
        open: k.open, high: k.high, low: k.low, close: k.close,
      })));

      if (analysis) {
        const entryTitle = analysis.ltfTrigger === "SCOB"
          ? "Entry B (SCOB)"
          : analysis.ltfTrigger === "CHOCH" ? "Entry B (LTF CHoCH)" : "Entry B";
        series.createPriceLine({ price: analysis.entryConservative, color: "#3b82f6", lineWidth: 1, title: entryTitle });
        series.createPriceLine({ price: analysis.entryAggressive, color: "#60a5fa", lineWidth: 1, lineStyle: 2, title: "Entry A" });
        series.createPriceLine({ price: analysis.stopLoss, color: "#ef4444", lineWidth: 1, title: "SL" });
        series.createPriceLine({ price: analysis.tp1, color: "#10b981", lineWidth: 1, lineStyle: 2, title: "TP1" });
        series.createPriceLine({ price: analysis.tp2, color: "#10b981", lineWidth: 1, title: "TP2" });
        if (analysis.inducement.price) {
          series.createPriceLine({ price: analysis.inducement.price, color: "#eab308", lineWidth: 1, lineStyle: 3, title: "IDM" });
        }
        // Plot actual structural evidence returned by the strategy engine.
        if (analysis.dealingRange) {
          series.createPriceLine({ price: analysis.dealingRange.high, color: "#f97316", lineWidth: 1, lineStyle: 0, title: "External Range High" });
          series.createPriceLine({ price: analysis.dealingRange.equilibrium, color: "#a78bfa", lineWidth: 1, lineStyle: 2, title: "EQ 50%" });
          series.createPriceLine({ price: analysis.dealingRange.low, color: "#06b6d4", lineWidth: 1, lineStyle: 0, title: "External Range Low" });
        }
        if (analysis.protectedHigh != null) series.createPriceLine({ price: analysis.protectedHigh, color: "#fb923c", lineWidth: 1, lineStyle: 3, title: "Protected HTF High" });
        if (analysis.protectedLow != null) series.createPriceLine({ price: analysis.protectedLow, color: "#22d3ee", lineWidth: 1, lineStyle: 3, title: "Protected HTF Low" });
        if (analysis.poi?.ob) {
          series.createPriceLine({ price: analysis.poi.ob.high, color: "#c084fc", lineWidth: 1, lineStyle: 2, title: "OB High" });
          series.createPriceLine({ price: analysis.poi.ob.mid, color: "#c084fc", lineWidth: 1, lineStyle: 3, title: "OB Mid" });
          series.createPriceLine({ price: analysis.poi.ob.low, color: "#c084fc", lineWidth: 1, lineStyle: 2, title: "OB Low" });
        }
        if (analysis.poi?.fvg) {
          series.createPriceLine({ price: analysis.poi.fvg.high, color: "#38bdf8", lineWidth: 1, lineStyle: 2, title: "FVG High" });
          series.createPriceLine({ price: analysis.poi.fvg.low, color: "#38bdf8", lineWidth: 1, lineStyle: 2, title: "FVG Low" });
        }
        if (analysis.liquiditySweep?.level != null) series.createPriceLine({ price: analysis.liquiditySweep.level, color: "#eab308", lineWidth: 1, lineStyle: 3, title: "Swept Liquidity" });
        if (analysis.choch.preRaidLevel != null) series.createPriceLine({ price: analysis.choch.preRaidLevel, color: "#f472b6", lineWidth: 1, lineStyle: 2, title: "Pre-raid CHoCH Level" });
        if (analysis.setup2?.protectedLevel != null) series.createPriceLine({ price: analysis.setup2.protectedLevel, color: "#facc15", lineWidth: 1, lineStyle: 0, title: "Setup 2 Protected Level" });
      }

      if (analysis?.dealingRange) {
        container.style.position = "relative";
        rangeLayer = document.createElement("div");
        rangeLayer.style.position = "absolute";
        rangeLayer.style.left = "0";
        rangeLayer.style.top = "0";
        rangeLayer.style.height = "360px";
        rangeLayer.style.pointerEvents = "none";
        rangeLayer.style.zIndex = "2";

        const premium = document.createElement("div");
        premium.style.position = "absolute";
        premium.style.left = "0";
        premium.style.right = "0";
        premium.style.background = "rgba(249, 115, 22, 0.10)";
        premium.style.borderTop = "1px solid rgba(249, 115, 22, 0.75)";
        premium.style.borderBottom = "1px dashed rgba(167, 139, 250, 0.85)";

        const discount = document.createElement("div");
        discount.style.position = "absolute";
        discount.style.left = "0";
        discount.style.right = "0";
        discount.style.background = "rgba(6, 182, 212, 0.10)";
        discount.style.borderBottom = "1px solid rgba(6, 182, 212, 0.75)";
        rangeLayer.append(premium, discount);
        container.appendChild(rangeLayer);

        const updateRangePosition = () => {
          if (disposed || !rangeLayer || !analysis?.dealingRange) return;
          const highY = series.priceToCoordinate(analysis.dealingRange.high);
          const equilibriumY = series.priceToCoordinate(analysis.dealingRange.equilibrium);
          const lowY = series.priceToCoordinate(analysis.dealingRange.low);
          rangeLayer.style.width = `${c.timeScale().width()}px`;
          if (highY == null || equilibriumY == null || lowY == null) {
            rangeLayer.style.display = "none";
            return;
          }
          rangeLayer.style.display = "block";
          premium.style.top = `${Math.min(highY, equilibriumY)}px`;
          premium.style.height = `${Math.abs(equilibriumY - highY)}px`;
          discount.style.top = `${Math.min(equilibriumY, lowY)}px`;
          discount.style.height = `${Math.abs(lowY - equilibriumY)}px`;
        };
        const scheduleRangeUpdate = () => {
          if (frame) cancelAnimationFrame(frame);
          frame = requestAnimationFrame(updateRangePosition);
        };

        c.timeScale().subscribeVisibleLogicalRangeChange(scheduleRangeUpdate);
        c.subscribeCrosshairMove(scheduleRangeUpdate);
        cleanups.push(() => c.timeScale().unsubscribeVisibleLogicalRangeChange(scheduleRangeUpdate));
        cleanups.push(() => c.unsubscribeCrosshairMove(scheduleRangeUpdate));
        container.addEventListener("pointermove", scheduleRangeUpdate, { passive: true });
        container.addEventListener("wheel", scheduleRangeUpdate, { passive: true });
        cleanups.push(() => container.removeEventListener("pointermove", scheduleRangeUpdate));
        cleanups.push(() => container.removeEventListener("wheel", scheduleRangeUpdate));
        resizeObserver = new ResizeObserver(scheduleRangeUpdate);
        resizeObserver.observe(container);
      }

      // Establish the final candle/price scale before positioning the range.
      c.timeScale().fitContent();
      if (rangeLayer) {
        const highY = series.priceToCoordinate(analysis!.dealingRange!.high);
        const equilibriumY = series.priceToCoordinate(analysis!.dealingRange!.equilibrium);
        const lowY = series.priceToCoordinate(analysis!.dealingRange!.low);
        rangeLayer.style.width = `${c.timeScale().width()}px`;
        if (highY != null && equilibriumY != null && lowY != null) {
          const [premium, discount] = Array.from(rangeLayer.children) as HTMLDivElement[];
          premium.style.top = `${Math.min(highY, equilibriumY)}px`;
          premium.style.height = `${Math.abs(equilibriumY - highY)}px`;
          discount.style.top = `${Math.min(equilibriumY, lowY)}px`;
          discount.style.height = `${Math.abs(lowY - equilibriumY)}px`;
        }
      }
      chart = c;
    })();

    return () => {
      disposed = true;
      if (frame) cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      cleanups.forEach((cleanup) => cleanup());
      chart?.remove();
    };
  }, [chartCandles, analysis]);

  // The backtest is a heavy synchronous sweep — it must NEVER run on every 15s price poll,
  // that is what froze the page. It runs on demand against a snapshot of the current data.
  const [btResult, setBtResult] = useState<Partial<Record<Mode, ReturnType<typeof runBacktest>>>>({});
  const [lastBacktestCandles, setLastBacktestCandles] = useState(0);
  const [lastBacktestCoverageDays, setLastBacktestCoverageDays] = useState<number | null>(null);
  const [backtestSnapshot, setBacktestSnapshot] = useState<{ symbol: string; matrix: string; provider: string; streams: { timeframe: string; candles: Candle[] }[] } | null>(null);
  const [backtestPhase, setBacktestPhase] = useState<string>("");
  const [backtestTiming, setBacktestTiming] = useState<{ fetchMs: number; btcMs: number; alignMs: number; computeMs: number } | null>(null);
  const [backtestProviders, setBacktestProviders] = useState<string[] | null>(null);
  const [comparisonReport, setComparisonReport] = useState<ControlledComparisonReport | null>(null);
  // Cumulative ledger: every run is merged into localStorage so the sample keeps growing past
  // whatever candle history the exchange can serve in one pull.
  const [cumulative, setCumulative] = useState<ReturnType<typeof runBacktest> | null>(null);
  const [cumulativeAt, setCumulativeAt] = useState<number>(0);

  const currentKey = ledgerKey({ symbol, matrix: matrix.name, mode });

  useEffect(() => {
    const l = loadLedger(currentKey);
    setCumulative(
      l ? statsFromTrades(l.trades, { filteredSetups: l.filteredSetups, noFillSetups: l.noFillSetups }) : null,
    );
    setCumulativeAt(l?.updatedAt ?? 0);
  }, [currentKey]);

  const empiricalEstimate = useMemo(() => {
    if (!analysis) return null;
    return estimateEmpiricalWinProbability(cumulative?.trades ?? [], {
      confluence: analysis.confluence.total,
      regime: analysis.marketRegime.regime,
    });
  }, [analysis, cumulative]);

  const runBacktests = async () => {
    // Do not start while a live chart load is already in progress.
    if (btRunning || loading || liveLoadingRef.current || exclusiveRef.current) return;
    exclusiveRef.current = true;
    setBtRunning(true);
    setLastBacktestCandles(0);
    setBacktestTiming(null);
    setBacktestProviders(null);
    setComparisonReport(null);
    setBacktestPhase("Waiting for pending BTC request");
    let fetchMs = 0;
    let btcMs = 0;
    let alignMs = 0;
    let computeMs = 0;
    const timedFetch = async (data: { symbol: string; assetType: string; pythSymbol?: string; timeframe: "M1" | "M5" | "M15" | "M30" | "1H" | "4H" | "1D"; limit: number }) => {
      const started = performance.now();
      try { return await fetchOhlcv({ data }); }
      finally { fetchMs += performance.now() - started; }
    };
    try {
      // Let any BTC context poll that began before the lock finish before requesting history.
      if (btcLoadPromiseRef.current) await btcLoadPromiseRef.current;

      const minutes: Record<string, number> = { M1: 1, M5: 5, M15: 15, M30: 30, "1H": 60, "4H": 240, "1D": 1440 };
      const historyLimit = (tf: keyof typeof minutes) => Math.ceil((30 * 24 * 60) / minutes[tf]) + 205;
      const base = { symbol, assetType: asset.type, pythSymbol: asset.pythSymbol };
      // Fetch 30 days plus structural warm-up, one timeframe at a time.
      setBacktestPhase("Downloading native LTF / MTF / HTF candles");
      const ltfRes = await timedFetch({ ...base, timeframe: matrix.ltf, limit: historyLimit(matrix.ltf) });
      const mtfRes = await timedFetch({ ...base, timeframe: matrix.mtf, limit: historyLimit(matrix.mtf) });
      const htfRes = await timedFetch({ ...base, timeframe: matrix.htf, limit: historyLimit(matrix.htf) });
      // Timestamp overlap cannot make candles from different exchanges equivalent.
      const providerCheck = validateBacktestProviderStreams([
        { timeframe: matrix.ltf, source: ltfRes.source, candleCount: ltfRes.candles.length, requestedCount: historyLimit(matrix.ltf) },
        { timeframe: matrix.mtf, source: mtfRes.source, candleCount: mtfRes.candles.length, requestedCount: historyLimit(matrix.mtf) },
        { timeframe: matrix.htf, source: htfRes.source, candleCount: htfRes.candles.length, requestedCount: historyLimit(matrix.htf) },
      ]);
      if (!providerCheck.valid) {
        throw new Error(
          "Backtest stopped: native timeframe provider mismatch or insufficient provider data. " +
          providerCheck.diagnostics.join(" · ") +
          ". All market timeframes must use one provider and return native candles; no mixed-feed backtest was run.",
        );
      }
      setBacktestProviders(providerCheck.diagnostics);
      // Provider history is authoritative: use only native candles and the shared
      // time window. Shorter history is valid; it must never be padded or resampled.
      const btcRequired = needsBtcFilter(symbol, asset.type);
      setBacktestPhase(btcRequired ? "Downloading BTC confluence history" : "Aligning native history");
      const btcStarted = performance.now();
      const btc = btcRequired
        ? await loadBtcCandles(matrix, fetchOhlcv as never, {
            micro: historyLimit(matrix.ltf),
            inter: historyLimit(matrix.mtf),
            macro: historyLimit(matrix.htf),
          })
        : undefined;
      btcMs = performance.now() - btcStarted;
      if (btcRequired && !btc) {
        throw new Error("BTC confluence feed returned too few native candles to evaluate safely.");
      }
      if (btcRequired && btc?.source !== providerCheck.provider) {
        throw new Error("Controlled comparison stopped: BTC confluence candles came from a different provider than the selected asset feed.");
      }

      const supporting: Candle[][] = [mtfRes.candles, htfRes.candles];
      const btcOffset = supporting.length;
      if (btc) supporting.push(btc.micro, btc.inter, btc.macro);

      setBacktestPhase("Aligning shared native history");
      const alignStarted = performance.now();
      const aligned = alignNativeBacktestHistory(ltfRes.candles, supporting, 200);
      if (!aligned) {
        throw new Error("The providers returned no usable shared history window across the required native timeframes.");
      }
      const [mtfHistory, htfHistory] = aligned.supporting;
      const alignedBtc = btc ? {
        micro: aligned.supporting[btcOffset],
        inter: aligned.supporting[btcOffset + 1],
        macro: aligned.supporting[btcOffset + 2],
      } : undefined;
      alignMs = performance.now() - alignStarted;
      const slice = closedUpTo(aligned.candles, Date.now()) ?? aligned.candles;
      if (slice.length < 400) {
        throw new Error(`Only ${slice.length} native LTF candles are available in the shared window; at least 400 are required (including warm-up).`);
      }
      setLastBacktestCoverageDays(aligned.coverageDays);
      // Retain the exact immutable native candles used by all backtest modes so
      // forensic reviews can reproduce signals and stop/target touches offline.
      setBacktestSnapshot({
        symbol, matrix: matrix.name, provider: providerCheck.provider!,
        streams: [
          { timeframe: matrix.ltf, candles: slice },
          { timeframe: matrix.mtf, candles: mtfHistory },
          { timeframe: matrix.htf, candles: htfHistory },
        ],
      });

      // Yield once after all network I/O; then perform the CPU-heavy sweep without polling.
      await new Promise((resolve) => setTimeout(resolve, 50));
      setLastBacktestCandles(slice.length);
      setBacktestPhase(`Evaluating ${slice.length} candles (every eligible candle)`);
      const computeStarted = performance.now();
      // Phase 8: run both existing modes sequentially against one immutable provider snapshot.
      // This is deliberately one exclusive operation; no second backtest or provider poll overlaps it.
      setBacktestPhase("Running Strict baseline on the shared snapshot");
      await new Promise((resolve) => setTimeout(resolve, 25));
      const strict = runBacktest({ requireMtfAlignment, requireHtfAlignment,
        symbol, matrix, candles: slice,
        mtfCandles: mtfHistory, htfCandles: htfHistory,
        assetType: asset.type, btc: alignedBtc, mode: "strict",
      });
      // Core SMC-only pass: the 35-point Core SMC module is the sole
      // confluence qualification gate. Supplemental modules remain intact and
      // visible in diagnostics, but their points do not qualify or reject setups.
      // Structural, chronology, entry, risk and execution safety remain enforced.
      // This experimental pass is isolated from Strict/Frequency production ledgers.
      setBacktestPhase("Running Core SMC-only 35-point pass");
      await new Promise((resolve) => setTimeout(resolve, 25));
      const coreOnly = runBacktest({ requireMtfAlignment, requireHtfAlignment,
        symbol, matrix, candles: slice,
        mtfCandles: mtfHistory, htfCandles: htfHistory,
        assetType: asset.type, btc: alignedBtc, mode: "strict",
        coreSMCOnly: true,
      });
      const coreWins = coreOnly.trades.filter((trade) => trade.outcome === "WIN");
      const coreLosses = coreOnly.trades.filter((trade) => trade.outcome === "LOSS");
      strict.coreSMCShadow = {
        candidateEvaluations: coreOnly.confluenceDiagnostics?.coreSMCPassed ?? 0,
        qualifiedSetups: coreOnly.qualifiedSignals,
        trades: coreOnly.totalTrades,
        wins: coreWins.length,
        losses: coreLosses.length,
        noFills: coreOnly.noFillSetups,
        winRate: coreOnly.winRate,
        netR: coreOnly.trades.reduce((sum, trade) => sum + trade.r, 0),
        avgR: coreOnly.avgR,
      };
      setBacktestPhase("Running Frequency comparison on the same snapshot");
      await new Promise((resolve) => setTimeout(resolve, 25));
      const frequency = runBacktest({ requireMtfAlignment, requireHtfAlignment,
        symbol, matrix, candles: slice,
        mtfCandles: mtfHistory, htfCandles: htfHistory,
        assetType: asset.type, btc: alignedBtc, mode: "frequency",
      });
      computeMs = performance.now() - computeStarted;
      const snapshotStreams = [
        { timeframe: matrix.ltf, provider: providerCheck.provider!, candles: slice },
        { timeframe: matrix.mtf, provider: providerCheck.provider!, candles: mtfHistory },
        { timeframe: matrix.htf, provider: providerCheck.provider!, candles: htfHistory },
        ...(alignedBtc ? [
          { timeframe: matrix.ltf + " BTC", provider: btc!.source, candles: alignedBtc.micro },
          { timeframe: matrix.mtf + " BTC", provider: btc!.source, candles: alignedBtc.inter },
          { timeframe: matrix.htf + " BTC", provider: btc!.source, candles: alignedBtc.macro },
        ] : []),
      ];
      const snapshotId = buildBacktestSnapshotId({ symbol, matrix: matrix.name, streams: snapshotStreams });
      const report = buildControlledComparisonReport({
        snapshotId, baselineSnapshotId: snapshotId, candidateSnapshotId: snapshotId,
        symbol, matrix: matrix.name, provider: providerCheck.provider!,
        from: aligned.from, to: aligned.to, strict, frequency,
      });
      setComparisonReport(report);
      setBacktestTiming({ fetchMs, btcMs, alignMs, computeMs });
      setBacktestPhase("Saving paired results");
      setBtResult({ strict, frequency });
      const runCoverage = { from: aligned.from, to: aligned.to };
      const strictLedgerResult = { ...strict };
      delete strictLedgerResult.coreSMCShadow;
      for (const [runModeForSave, result] of [["strict", strictLedgerResult], ["frequency", frequency]] as const) {
        const runKeyForSave = ledgerKey({ symbol, matrix: matrix.name, mode: runModeForSave });
        mergeIntoLedger(runKeyForSave, result, runCoverage);
      }
      const selectedKey = ledgerKey({ symbol, matrix: matrix.name, mode });
      const l = loadLedger(selectedKey);
      setCumulative(l ? statsFromTrades(l.trades, { filteredSetups: l.filteredSetups, noFillSetups: l.noFillSetups }) : null);
      setCumulativeAt(l?.updatedAt ?? 0);
    } catch (e) {
      // Keep the full runtime stack visible to users on mobile, where DevTools
      // is often unavailable. The short message alone hides the module/line
      // needed to diagnose temporal-dead-zone and circular-import failures.
      console.error("[backtest] full failure details", e);
      const detail = e instanceof Error
        ? [e.message, e.stack].filter(Boolean).join("\n\n")
        : String(e);
      window.alert("Backtest failed\n\n" + detail);
    } finally {
      setBacktestPhase("");
      exclusiveRef.current = false;
      setBtRunning(false);
    }
  };

  // Any change of symbol or matrix invalidates the previous result.
  useEffect(() => { setBtResult({}); setComparisonReport(null); setLastBacktestCandles(0); setLastBacktestCoverageDays(null); setBacktestSnapshot(null); }, [symbol, matrix]);

  const backtest = btResult[mode] ?? null;
  const strictResult = btResult.strict;
  const frequencyResult = btResult.frequency;
  // 200 bars of warm-up are consumed before the first score, and the sweep stops 5 bars early.
  const sweptCandles = lastBacktestCandles || candles.length;
  const evaluatedCandles = Math.max(0, sweptCandles - 205);
  const evaluatedLabel = `${sweptCandles} loaded · ${evaluatedCandles} evaluated · 200 warm-up${lastBacktestCoverageDays == null ? "" : ` · ${lastBacktestCoverageDays.toFixed(1)} shared days`}`;

  return (
    <AppShell title="Chart" subtitle={source ? `Live via ${source.toUpperCase()}` : "Live OHLCV + backtest"}>
      <div className="px-3 space-y-3">
        {analysis ? (
          <div className="rounded-2xl border border-border bg-card p-3 text-xs space-y-1">
            <div className="font-semibold">Empirical win probability</div>
            {analysis.setupQuality.status !== "READY" ? (
              <p className="text-muted-foreground">Unavailable until this setup is READY. Rule grade and confluence score are not probabilities.</p>
            ) : empiricalEstimate?.probability == null ? (
              <p className="text-muted-foreground">Insufficient prior resolved trades: {empiricalEstimate?.sampleSize ?? 0}/{empiricalEstimate?.minimumSamples ?? 30} required. No percentage is published.</p>
            ) : (
              <>
                <div className="text-xl font-semibold">{(empiricalEstimate.probability * 100).toFixed(1)}%</div>
                <p className="text-muted-foreground">95% Wilson interval {(empiricalEstimate.lowerBound! * 100).toFixed(1)}–{(empiricalEstimate.upperBound! * 100).toFixed(1)}% · {empiricalEstimate.wins}/{empiricalEstimate.sampleSize} wins · {empiricalEstimate.source.replaceAll("_", " ").toLowerCase()} cohort.</p>
              </>
            )}
            <p className="text-[10px] text-muted-foreground">Based only on completed outcomes before now, matched to this setup confluence band and market regime. Per symbol, matrix and mode; 30 resolved outcomes minimum. Legacy ledger rows without signal/exit chronology are excluded.</p>
          </div>
        ) : null}

        {analysis?.counterTrendAllowed ? (
          <div className="rounded-2xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-400">
            Counter-trend unlocked — {analysis.direction}. {analysis.counterTrendReason} Bias source: {analysis.biasTimeframe} MTF.
          </div>
        ) : null}
        <div className="rounded-2xl border border-border bg-card p-3 space-y-2">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <SymbolPicker value={asset} onChange={setAsset} />
            <select aria-label="Strategy matrix" className="min-w-0 bg-background border border-border rounded-lg px-2 py-2" value={matrix.name} onChange={(e) => setMatrix(ALL_MATRICES.find((m) => m.name === e.target.value) ?? MATRIX_C)}>
              {ALL_MATRICES.map((m) => <option key={m.name} value={m.name}>{m.label} · {m.ltf}</option>)}
            </select>
            <select aria-label="Chart candle timeframe" className="min-w-0 bg-background border border-border rounded-lg px-2 py-2" value={chartTimeframe} onChange={(e) => setChartTimeframe(e.target.value as ChartTimeframe)}>
              {CHART_TIMEFRAMES.map((tf) => <option key={tf.value} value={tf.value}>{tf.label}</option>)}
            </select>
            <button onClick={load} disabled={loading || btRunning} className="bg-primary/10 border border-primary/30 text-primary rounded-lg px-2 py-2 flex items-center justify-center gap-1">
              <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} /> Refresh
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <label className="flex items-center gap-2 rounded-lg border border-border px-2 py-2">
              <input type="checkbox" checked={requireMtfAlignment} onChange={(e) => setRequireMtfAlignment(e.target.checked)} className="h-4 w-4 accent-primary" />
              <span>Require MTF alignment</span>
            </label>
            <label className="flex items-center gap-2 rounded-lg border border-border px-2 py-2">
              <input type="checkbox" checked={requireHtfAlignment} onChange={(e) => setRequireHtfAlignment(e.target.checked)} className="h-4 w-4 accent-primary" />
              <span>Require HTF alignment</span>
            </label>
          </div>
          <div className="flex items-center justify-between text-[10px] text-muted-foreground uppercase tracking-widest">
            <span>{formatMatrix(matrix)} · strategy matrix</span>
            <span>Chart: {CHART_TIMEFRAMES.find((tf) => tf.value === chartTimeframe)?.label ?? chartTimeframe} · {chartCandles.length} candles{chartSource ? ` · ${chartSource.toUpperCase()}` : ""}{lastUpdate ? ` · Updated ${new Date(lastUpdate).toLocaleTimeString()}` : ""}</span>
          </div>
          <div ref={chartRef} className="w-full h-[360px] rounded-lg overflow-hidden" />
          {analysis ? (
            <div className="flex items-center gap-2 text-xs">
              {analysis.direction === "LONG" ? <TrendingUp className="h-3.5 w-3.5 text-emerald-400" /> : <TrendingDown className="h-3.5 w-3.5 text-red-400" />}
              <span className={analysis.direction === "LONG" ? "text-emerald-400" : "text-red-400"}>{analysis.direction}</span>
              <span className="text-muted-foreground">· Score {analysis.confluence.total}/100 · {analysis.confluence.triggered ? "FULL STRATEGY QUALIFIED" : "FILTERED"}</span>
              <span className="text-muted-foreground">· {analysis.fibZone}</span>
              <span className="ml-auto text-muted-foreground">Px {analysis.currentPrice.toFixed(2)}</span>
            </div>
          ) : null}
        </div>

        {analysis ? (
          <div className="rounded-2xl border border-border bg-card p-3 space-y-1">
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground">Chart structure trace · live engine evidence</div>
            <p className="text-[11px]">External range: {analysis.dealingRange.low.toPrecision(7)} — {analysis.dealingRange.high.toPrecision(7)} · EQ {analysis.dealingRange.equilibrium.toPrecision(7)}</p>
            <p className="text-[11px]">Protected HTF low/high: {analysis.protectedLow?.toPrecision(7) ?? "unconfirmed"} / {analysis.protectedHigh?.toPrecision(7) ?? "unconfirmed"}</p>
            <p className="text-[11px]">Selected {analysis.poiOrigin ?? "—"} POI ({analysis.poi.status}): OB {analysis.poi.ob.low.toPrecision(7)}–{analysis.poi.ob.high.toPrecision(7)} · midpoint {analysis.poi.ob.mid.toPrecision(7)}</p>
            <p className="text-[11px]">FVG: {analysis.poi.fvg ? `${analysis.poi.fvg.low.toPrecision(7)}–${analysis.poi.fvg.high.toPrecision(7)}` : "none selected"} · IDM {analysis.inducement.price ? analysis.inducement.price.toPrecision(7) : "none"}</p>
            <p className="text-[11px]">Liquidity sweep: {analysis.liquiditySweep?.swept ? `${analysis.liquiditySweep.timeframe ?? "—"} · level ${analysis.liquiditySweep.level?.toPrecision(7) ?? "—"} · wick ${analysis.liquiditySweep.price?.toPrecision(7) ?? "—"}` : "not confirmed"}</p>
            <p className="text-[11px]">CHoCH: {analysis.choch.valid ? `${analysis.choch.validationType} · pre-raid level ${analysis.choch.preRaidLevel?.toPrecision(7) ?? "—"} · ${analysis.choch.ts != null ? new Date(analysis.choch.ts).toLocaleString() : "time unavailable"}` : analysis.choch.message}</p>
            <p className="text-[11px]">Lifecycle: {analysis.setupModel ?? "NONE"} · {analysis.setupState ?? "—"} · LTF {analysis.ltfTrigger ?? "NONE"} / SCOB {analysis.scob?.phase ?? "—"}</p>
            {analysis.institutional ? <div className="border-t border-border pt-2 mt-2">
              <div className="text-[10px] uppercase tracking-wide">Institutional diagram checks · {analysis.institutional.applied ? "applied" : "not applied"}</div>
              {analysis.institutional.checks.map((check) => <p key={check.key} className="text-[10px] text-muted-foreground">{check.passed ? "PASS" : check.hard ? "BLOCK" : "FAIL"} · {check.label} · {check.detail}</p>)}
            </div> : null}
          </div>
        ) : null}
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
              {analysis.confluence.modules.map((m) => (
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
                {analysis.confluence.total}/100 · trigger ≥{analysis.confluence.threshold}
              </span>
            </div>
          </div>
        ) : null}

        <div className="rounded-2xl border border-border bg-card p-3">
          <div className="flex items-center justify-between mb-2">
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground">Backtest</div>
            <div className="flex items-center gap-2 text-xs">
              <span className="text-muted-foreground">30-day provider history</span>
              <div className="flex rounded border border-border overflow-hidden">
                <button onClick={() => setMode("strict")} className={`px-2 py-0.5 ${mode === "strict" ? "bg-primary/20 text-primary" : "text-muted-foreground"}`}>Strict</button>
                <button onClick={() => setMode("frequency")} className={`px-2 py-0.5 ${mode === "frequency" ? "bg-primary/20 text-primary" : "text-muted-foreground"}`}>Freq</button>
              </div>
              <button
                onClick={runBacktests}
                disabled={btRunning || loading}
                className="rounded border border-primary/30 bg-primary/10 px-2 py-0.5 text-primary disabled:opacity-50"
              >
                {btRunning ? "Exclusive run…" : backtest ? "Re-run 30d" : "Run 30d"}
              </button>
            </div>
          </div>
          {btRunning ? (
            <p className="text-xs text-muted-foreground">{backtestPhase || "Backtest running"} · live refresh and BTC polling are paused.</p>
          ) : backtest ? (
            <>
              <div className="grid grid-cols-4 gap-2 text-center text-xs">
                <Stat label="Trades" value={String(backtest.totalTrades)} />
                <Stat label="Win %" value={backtest.winRate.toFixed(1)} accent={backtest.winRate >= 60 ? "green" : "red"} />
                <Stat label="PF" value={isFinite(backtest.profitFactor) ? backtest.profitFactor.toFixed(2) : "∞"} />
                <Stat label="Avg R" value={backtest.avgR.toFixed(2)} accent={backtest.avgR >= 0 ? "green" : "red"} />
              </div>
              <div className="mt-2 grid grid-cols-5 gap-2 text-center text-xs">
                <Stat label="SL hits" value={String(backtest.slHits)} accent="red" />
                <Stat label="TP1 exits" value={String(backtest.tp1Hits)} accent="green" />
                <Stat label="TP2 hits" value={String(backtest.tp2Hits)} accent="green" />
                <Stat label="Timed out" value={String(backtest.timedOutTrades)} />
                <Stat label="No fill" value={String(backtest.noFillSetups)} />
                <Stat label="Runner wins" value={String(backtest.unfilledRunners ?? 0)} />
              </div>
              <p className="mt-2 text-[10px] text-muted-foreground">
                  {evaluatedLabel} · {backtest.signalsScored} scored → {backtest.qualifiedSignals} Core SMC-qualified setups →{" "}
                {backtest.filteredSetups} rejected → {backtest.noFillSetups} never filled → {backtest.totalTrades} traded.
              </p>
              <p className="mt-1 text-[10px] text-muted-foreground">
                OB mean-threshold limit entry only (no market fills) · one position at a time · TP1 touched on{" "}
                {backtest.tp1Touches} trade(s) · a candle spanning SL and TP is resolved as SL first.
              </p>
              <div className="mt-2 rounded-lg border border-border/60 p-2 text-[10px] text-muted-foreground">
                <p className="font-medium text-foreground">Pre-qualification rejection funnel</p>
                <p>
                  Confluence below threshold: {backtest.rejectedConfluence ?? 0} · HTF-bias rule: {backtest.rejectedHtfBias ?? 0} ·
                  Invalid/unprotected POI: {backtest.rejectedPoi ?? 0} · No LTF CHoCH/SCOB: {backtest.rejectedPrematureLtf ?? 0} ·
                  POI tap/chronology: {backtest.rejectedPoiTap ?? 0} · Duplicate/consumed setup: {backtest.rejectedDuplicateSetup ?? 0}
                </p>
                <details className="mt-1">
                  <summary className="cursor-pointer text-foreground">Confluence diagnosis ({backtest.confluenceDiagnostics?.evaluations ?? 0} evaluations)</summary>
                  {backtest.confluenceDiagnostics ? (() => {
                    const d = backtest.confluenceDiagnostics;
                    const moduleRows = Object.entries(d.modules).sort((a, b) => a[0].localeCompare(b[0]));
                    const checklistRows = Object.entries(d.checklistFailures).sort((a, b) => b[1].failed - a[1].failed);
                    return <div className="mt-2 space-y-1">
                      <p>Average score: {d.evaluations ? (d.scoreSum / d.evaluations).toFixed(1) : "—"} · Maximum: {d.scoreMax} · Core SMC passed: {d.coreSMCPassed} · Core passed but score below 70: {d.coreSMCPassedBelowThreshold} · Core passed with every supplemental module failing: {d.coreSMCPassedNoSupplementalModules}</p>
                      <p>Score distribution: {Object.entries(d.scoreBuckets).map(([range, count]) => `${range}: ${count}`).join(" · ")}</p>
                      <p className="font-medium text-foreground">Module pass/fail</p>
                      {moduleRows.map(([key, stat]) => <p key={key}>{stat.label}: passed {stat.passed} · failed {stat.failed} · points awarded {stat.pointsAwarded} / {stat.max * d.evaluations}</p>)}
                      <p className="font-medium text-foreground">Most common failed checklist rules</p>
                      {checklistRows.length ? checklistRows.map(([key, stat]) => <p key={key}>{stat.label}: failed {stat.failed}</p>) : <p>No failed checklist rules recorded.</p>}
                      <p className="font-medium text-foreground">Failure reasons within each checklist rule</p>
                      {Object.entries(d.checklistFailureDetails).sort((a, b) => b[1].failed - a[1].failed).slice(0, 12).map(([key, stat]) => <p key={key}>{stat.label}: {stat.detail} · {stat.failed}</p>)}
                    </div>;
                  })() : <p>Rerun the backtest to collect confluence diagnostics.</p>}
                </details>
                {backtest.coreSMCShadow && <div className="mt-2 rounded border border-dashed p-2">
                  <p className="font-medium text-foreground">Core SMC qualification diagnostic · 35-point Core module</p>
                  <p>Core SMC-passing evaluations: {backtest.coreSMCShadow.candidateEvaluations} · Qualified setups: {backtest.coreSMCShadow.qualifiedSetups} · Filled trades: {backtest.coreSMCShadow.trades}</p>
                  <p>Wins: {backtest.coreSMCShadow.wins} · Losses: {backtest.coreSMCShadow.losses} · No fills: {backtest.coreSMCShadow.noFills} · Win rate: {backtest.coreSMCShadow.winRate.toFixed(1)}%</p>
                  <p>Net R: {backtest.coreSMCShadow.netR.toFixed(2)} · Average R: {backtest.coreSMCShadow.avgR.toFixed(2)}</p>
                  <p className="text-xs text-muted-foreground">Core SMC is the qualification gate for Strict/Frequency and live scanning. Supplemental module points remain diagnostic only.</p>
                </div>}
                <p className="mt-1 font-medium text-foreground">Qualified setup execution filters</p>
                <p>
                  Entry distance: {backtest.rejectedEntryDistance ?? 0} · Stop geometry: {backtest.rejectedStopGeometry ?? 0} ·
                  Target reward/distance: {backtest.rejectedTargetReward ?? 0} · Friction: {backtest.rejectedFriction ?? 0} ·
                  Invalid risk: {backtest.rejectedInvalidRisk ?? 0} · Wrong-side stop/target: {backtest.rejectedDirectionalGeometry ?? 0}
                </p>
                <details className="mt-1">
                  <summary className="cursor-pointer text-foreground">
                    Trace qualified setups ({backtest.setupDiagnostics?.length ?? 0})
                  </summary>
                  <div className="mt-2 space-y-2">
                    {(backtest.setupDiagnostics ?? []).map((setup, index) => (
                      <div key={`${setup.ts}-${setup.poiTs}-${index}`} className="rounded-md bg-muted/30 p-2">
                        <p className="font-medium text-foreground">
                          {new Date(setup.ts).toLocaleString()} · {setup.direction} · {setup.trigger} · {setup.status.replaceAll("_", " ")}
                        </p>
                        <p>
                          POI {new Date(setup.poiTs).toLocaleString()} · score {setup.confluence} ·
                          entry {setup.entry.toPrecision(7)} · SL {setup.sl.toPrecision(7)} · TP1 {setup.tp1.toPrecision(7)} · TP2 {setup.tp.toPrecision(7)}
                        </p>
                        <p>
                          Entry {setup.entryDistanceAtr == null ? "—" : `${setup.entryDistanceAtr.toFixed(2)} ATR`} ·
                          Stop {setup.stopDistanceAtr == null ? "—" : `${setup.stopDistanceAtr.toFixed(2)} ATR`} ·
                          Target {setup.grossTargetR == null ? "—" : `${setup.grossTargetR.toFixed(2)}R`} ·
                          Friction {setup.frictionR == null ? "—" : `${setup.frictionR.toFixed(3)}R`}
                        </p>
                        {setup.stopAudit ? <p>
                          Stop provenance: anchor {setup.stopAudit.anchorSource} @ {setup.stopAudit.anchorPrice.toPrecision(7)} ·
                          HTF protected reference (not SL anchor) {setup.stopAudit.protectedLevel?.toPrecision(7) ?? "none"} ·
                          {setup.stopAudit.protectedLevelTimeframe ?? "HTF"} candle {setup.stopAudit.protectedLevelIndex ?? "—"} ·
                          {setup.stopAudit.protectedLevelTs != null ? new Date(setup.stopAudit.protectedLevelTs).toLocaleString() : "timestamp unavailable"} ·
                          age {setup.stopAudit.protectedLevelAgeBars ?? "—"} HTF bars ·
                          POI origin {setup.stopAudit.poiOriginTs != null ? new Date(setup.stopAudit.poiOriginTs).toLocaleString() : "—"} ·
                          protected level {setup.stopAudit.protectedLevelAfterPoi == null ? "chronology unknown" : setup.stopAudit.protectedLevelAfterPoi ? "formed at/after POI" : "predates POI"} ·
                          distance from POI {setup.stopAudit.protectedLevelDistanceFromPoi?.toPrecision(7) ?? "—"} ·
                          distance from entry {setup.stopAudit.protectedLevelDistanceFromEntry?.toPrecision(7) ?? "—"}
                        </p> : null}
                        <p>
                          Bias: HTF {setup.htfBias ?? "—"} · {setup.biasTimeframe ?? "—"} · MTF {setup.mtfBias ?? "—"} ·
                          counter-trend {setup.counterTrendAllowed ? "UNLOCKED" : "locked"}
                        </p>
                        {setup.biasReason ? <p>{setup.biasReason}</p> : null}
                        {setup.counterTrendReason ? <p>{setup.counterTrendReason}</p> : null}
                        <p>
                          POI: {setup.poiTrack ?? "—"} / {setup.poiOrigin ?? "—"} · {setup.poiLabel ?? "—"} ·
                          {setup.setupModel ?? "—"} / {setup.setupState ?? "—"}
                        </p>
                        {setup.sweep ? <p>
                          Sweep: {setup.sweep.swept ? "CONFIRMED" : "not confirmed"} · {setup.sweep.message}
                          {setup.sweep.level != null ? " · level " + setup.sweep.level.toPrecision(7) : ""}
                          {setup.sweep.price != null ? " · wick " + setup.sweep.price.toPrecision(7) : ""}
                        </p> : null}
                        {setup.choch ? <p>
                          CHoCH: {setup.choch.valid ? "valid" : "not valid"} · {setup.choch.validationType} · {setup.choch.message}
                        </p> : null}
                        {setup.scob ? <div>
                          <p>SCOB: {setup.scob.phase} · {setup.scob.reason}</p>
                          {setup.scob.candles?.length ? <p>SCOB candles: {setup.scob.candles.map((c) => `${c.label} ${new Date(c.ts).toLocaleString()} O ${c.open.toPrecision(7)} H ${c.high.toPrecision(7)} L ${c.low.toPrecision(7)} C ${c.close.toPrecision(7)}`).join(" · ")}</p> : null}
                          {setup.setup2?.raidTs != null && setup.scob.candles?.length ? <p>Setup 2 / SCOB order: {setup.scob.candles[0].ts > setup.setup2.raidTs ? "SCOB sequence starts after the selected raid" : setup.scob.candles[setup.scob.candles.length - 1].ts < setup.setup2.raidTs ? "SCOB sequence precedes the selected raid" : "selected raid overlaps the SCOB sequence"}</p> : null}
                        </div> : null}
                        {setup.setup1Lifecycle ? <p>Setup 1 lifecycle audit (diagnostic only): POI age {setup.setup1Lifecycle.poiAgeBars} LTF bars · POI key {setup.setup1Lifecycle.poiKey} · generic sweep {setup.setup1Lifecycle.sweepTs != null ? new Date(setup.setup1Lifecycle.sweepTs).toLocaleString() : "not selected"} ({setup.setup1Lifecycle.sweepTimeframe ?? "unknown TF"}) · sweep key {setup.setup1Lifecycle.sweepKey ?? "—"} · stop beyond protected level {setup.setup1Lifecycle.stopBeyondProtectedLevel == null ? "unknown" : setup.setup1Lifecycle.stopBeyondProtectedLevel ? "YES" : "NO"}</p> : null}
                        {setup.setup2 ? <p>Setup 2 chronology: protected level {setup.setup2.protectedLevel?.toPrecision(7) ?? "—"} · active {setup.setup2.protectedLevelTs != null ? new Date(setup.setup2.protectedLevelTs).toLocaleString() : "—"} · raid {setup.setup2.raidTs != null ? new Date(setup.setup2.raidTs).toLocaleString() : "—"} · raid extreme {setup.setup2.raidExtreme?.toPrecision(7) ?? "—"} · chronology {setup.setup2.protectedLevelTs != null && setup.setup2.raidTs != null ? (setup.setup2.raidTs > setup.setup2.protectedLevelTs ? "PASS" : "FAIL") : "INCOMPLETE"}</p> : null}
                        {setup.setup2?.raidCandle ? <p>Setup 2 selected raid candle: {new Date(setup.setup2.raidCandle.ts).toLocaleString()} · O {setup.setup2.raidCandle.open.toPrecision(7)} H {setup.setup2.raidCandle.high.toPrecision(7)} L {setup.setup2.raidCandle.low.toPrecision(7)} C {setup.setup2.raidCandle.close.toPrecision(7)}</p> : null}
                        {setup.sweep?.candle ? <p>Generic liquidity sweep ({setup.sweep.timeframe ?? "unknown TF"}): {new Date(setup.sweep.candle.ts).toLocaleString()} · O {setup.sweep.candle.open.toPrecision(7)} H {setup.sweep.candle.high.toPrecision(7)} L {setup.sweep.candle.low.toPrecision(7)} C {setup.sweep.candle.close.toPrecision(7)} · level {setup.sweep.level?.toPrecision(7) ?? "—"} · wick {setup.sweep.price?.toPrecision(7) ?? "—"}</p> : null}
                        {setup.setup2?.raidCandle && setup.sweep?.candle ? <p>Raid comparison: {setup.setup2.raidCandle.ts === setup.sweep.candle.ts ? "same timestamp" : setup.setup2.raidCandle.ts < setup.sweep.candle.ts ? "Setup 2 raid earlier" : "generic sweep earlier"} · wick-price difference {Math.abs((setup.setup2.raidExtreme ?? 0) - (setup.sweep.price ?? 0)).toPrecision(7)}</p> : null}
                        {setup.scob?.candles?.length === 4 ? (() => {
                          const [, c2, c3, c4] = setup.scob.candles;
                          const bodyBoundary = setup.direction === "LONG" ? Math.max(c2.open, c2.close) : Math.min(c2.open, c2.close);
                          const confirmationMargin = setup.direction === "LONG" ? c3.close - bodyBoundary : bodyBoundary - c3.close;
                          const c4Directional = setup.direction === "LONG" ? c4.close > c4.open : c4.close < c4.open;
                          const c4VsC2Open = setup.direction === "LONG" ? c4.close - c2.open : c2.open - c4.close;
                          const chochBeforeScob = setup.choch?.valid && setup.choch.ts != null && setup.choch.ts <= c4.ts;
                          return <div>
                            <p>SCOB C3 confirmation margin: {confirmationMargin.toPrecision(7)} · {confirmationMargin > 0 ? "beyond C2 body" : "not beyond C2 body"}</p>
                            <p>SCOB C4 close direction: {c4Directional ? "with trade direction" : "against trade direction"} · C4 close vs C2 open: {c4VsC2Open.toPrecision(7)} {c4VsC2Open >= 0 ? "favourable side" : "adverse side"}</p>
                            <p>CHoCH relationship: {setup.choch?.valid ? (chochBeforeScob ? "valid CHoCH timestamp is on/before C4" : "valid CHoCH timestamp is after C4") : "no valid CHoCH at this signal"} · {setup.choch?.ts != null ? new Date(setup.choch.ts).toLocaleString() : "no valid CHoCH timestamp"}</p>
                          </div>;
                        })() : null}
                        {setup.checklist?.length ? <div>
                          {setup.checklist.map((rule) => (
                            <p key={rule.key}>
                              {rule.passed ? "✓" : "×"} {rule.label}: {rule.detail}
                            </p>
                          ))}
                        </div> : null}
                        {setup.confluenceModules?.length ? <p>
                          Confluence: {setup.confluenceModules.map((module) => module.key + " " + module.points + "/" + module.max).join(" · ")}
                        </p> : null}
                        {setup.detail ? <p>{setup.detail}</p> : null}
                        {setup.fillTs ? <p>
                          Filled: {new Date(setup.fillTs).toLocaleString()} · Exit: {setup.exitReason ?? "—"} ·
                          {setup.exit != null ? " price " + setup.exit.toPrecision(7) : ""} ·
                          {setup.realizedR != null ? setup.realizedR.toFixed(2) + "R net" : ""} ·
                          {setup.barsHeld != null ? setup.barsHeld + " bars" : ""} ·
                          TP1 touched: {setup.tp1Touched ? "yes" : "no"}
                        </p> : null}
                      </div>
                    ))}
                  </div>
                </details>
              </div>
            </>
          ) : (
            <p className="text-xs text-muted-foreground">
              "Press Run 30d to fetch native provider candles and run an exclusive historical backtest."
            </p>
          )}
          {backtestProviders ? (
            <p className="mt-1 text-[10px] text-muted-foreground">
              Native feed: {backtestProviders.join(" · ")}. Provider identity verified across LTF / MTF / HTF.
            </p>
          ) : null}
          {backtestTiming ? (
            <p className="mt-1 text-[10px] text-muted-foreground">
              Runtime: provider {(backtestTiming.fetchMs / 1000).toFixed(1)}s · BTC {(backtestTiming.btcMs / 1000).toFixed(1)}s · alignment {(backtestTiming.alignMs / 1000).toFixed(2)}s · SMC sweep {(backtestTiming.computeMs / 1000).toFixed(1)}s.
            </p>
          ) : null}
          {backtest?.smcProfile ? (
            <p className="mt-1 text-[10px] text-muted-foreground">
              SMC profile (aggregate): {Object.entries(backtest.smcProfile).sort((a, b) => b[1] - a[1]).map(([name, ms]) => name.endsWith("Calls") ? `${name} ${ms} calls` : `${name} ${(ms / 1000).toFixed(1)}s`).join(" · ")}.
            </p>
          ) : null}
          {!btRunning && !backtest && candles.length >= 400 ? (
            <p className="mt-1 text-[10px] text-muted-foreground">{evaluatedLabel} · {candles.length} candles fetched.</p>
          ) : null}
          {comparisonReport ? (
            <div className="mt-3 rounded-lg border border-border p-2 text-[11px] space-y-1">
              <p className="font-medium">Phase 8 controlled comparison · same native snapshot</p>
              <p>{comparisonReport.symbol} · Matrix {comparisonReport.matrix} · {comparisonReport.provider} · {new Date(comparisonReport.from).toLocaleDateString()}–{new Date(comparisonReport.to).toLocaleDateString()}</p>
              <p>Strict baseline: {comparisonReport.baseline.trades} trades · {comparisonReport.baseline.winRate.toFixed(1)}% WR · {comparisonReport.baseline.profitFactor == null ? "∞" : comparisonReport.baseline.profitFactor.toFixed(2)} PF · {comparisonReport.baseline.avgR.toFixed(2)} avg R · {comparisonReport.baseline.netR.toFixed(2)} net R · {comparisonReport.baseline.maxDrawdownR.toFixed(2)}R max DD.</p>
              <p>Frequency: {comparisonReport.candidate.trades} trades · {comparisonReport.candidate.winRate.toFixed(1)}% WR · {comparisonReport.candidate.profitFactor == null ? "∞" : comparisonReport.candidate.profitFactor.toFixed(2)} PF · {comparisonReport.candidate.avgR.toFixed(2)} avg R · {comparisonReport.candidate.netR.toFixed(2)} net R · {comparisonReport.candidate.maxDrawdownR.toFixed(2)}R max DD.</p>
              <p>Frequency − Strict: {comparisonReport.delta.trades} trades · {comparisonReport.delta.winRate >= 0 ? "+" : ""}{comparisonReport.delta.winRate.toFixed(1)} pp WR · {comparisonReport.delta.profitFactor == null ? "—" : `${comparisonReport.delta.profitFactor >= 0 ? "+" : ""}${comparisonReport.delta.profitFactor.toFixed(2)}`} PF · {comparisonReport.delta.avgR >= 0 ? "+" : ""}{comparisonReport.delta.avgR.toFixed(2)} avg R · {comparisonReport.delta.netR >= 0 ? "+" : ""}{comparisonReport.delta.netR.toFixed(2)} net R · {comparisonReport.delta.maxDrawdownR >= 0 ? "+" : ""}{comparisonReport.delta.maxDrawdownR.toFixed(2)}R max DD.</p>
              <p className="text-muted-foreground">Snapshot {comparisonReport.snapshotId}. {comparisonReport.caveat}</p>
            </div>
          ) : null}
          {strictResult || frequencyResult ? (
            <div className="mt-3 grid grid-cols-2 gap-2 text-[11px]">
              {strictResult ? <div className="border border-border rounded-lg p-2">
                <div className="text-muted-foreground uppercase tracking-widest text-[9px]">Strict</div>
                <div>{strictResult.totalTrades} trades · {strictResult.winRate.toFixed(0)}% WR</div>
                <div className="text-muted-foreground">Filtered {strictResult.filteredSetups}</div>
              </div> : null}
              {frequencyResult ? <div className="border border-border rounded-lg p-2">
                <div className="text-muted-foreground uppercase tracking-widest text-[9px]">Frequency</div>
                <div>{frequencyResult.totalTrades} trades · {frequencyResult.winRate.toFixed(0)}% WR</div>
                <div className="text-muted-foreground">Filtered {frequencyResult.filteredSetups}</div>
              </div> : null}
            </div>
          ) : null}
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
              {cumulative.empiricalCalibration ? (
                <div className="mt-2 border-t border-border/60 pt-2 space-y-1">
                  <p className="font-medium text-foreground">Walk-forward calibration · no look-ahead</p>
                  <p>{cumulative.empiricalCalibration.scoredPredictions} predictions scored / {cumulative.empiricalCalibration.eligibleTrades} chronologically valid trades · {cumulative.empiricalCalibration.insufficientPredictions} lacked the minimum prior sample.</p>
                  <p>Brier score {cumulative.empiricalCalibration.brierScore == null ? "—" : cumulative.empiricalCalibration.brierScore.toFixed(4)} · log loss {cumulative.empiricalCalibration.logLoss == null ? "—" : cumulative.empiricalCalibration.logLoss.toFixed(4)} · lower is better.</p>
                  <p>{cumulative.empiricalCalibration.excludedTradesWithoutChronology} legacy trades excluded because signal and resolution timestamps are unavailable.</p>
                  {cumulative.empiricalCalibration.reliability.map((bin) => (
                    <p key={bin.bucket}>{bin.bucket}: {bin.predictions} predictions · mean forecast {(bin.meanPredicted * 100).toFixed(1)}% · observed {(bin.observedWinRate * 100).toFixed(1)}%</p>
                  ))}
                </div>
              ) : null}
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
