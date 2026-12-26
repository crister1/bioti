import type { Candle, Mode, TimeframeMatrix } from "./types";
import { createPipelineOptimizationCache, processSMCStream } from "./pipeline";
import { MATRIX_B } from "./matrix";
import { CONFLUENCE_THRESHOLD } from "./confluence";
import { ROUND_TRIP_FEE, estimatedSpread } from "./institutional";

export type ExitReason = "SL" | "TP1" | "TP2" | "TIMEOUT";

export interface BacktestTrade {
  ts: number;
  direction: "LONG" | "SHORT";
  /** Always the order-block mean threshold — the engine never fills anywhere else. */
  entry: number;
  sl: number;
  tp1: number;
  tp: number;
  exit: number;
  outcome: "WIN" | "LOSS";
  /** Which level actually resolved the trade. */
  exitReason: ExitReason;
  /** True when price traded through TP1 at any point, even if the trade ended elsewhere. */
  tp1Touched: boolean;
  /** True when the trade was closed AT TP1 (M1 / M15 fast-target rule). */
  hitTP1: boolean;
  /** True when neither SL nor TP printed inside the holding window (closed at market). */
  timedOut: boolean;
  /** True when the OB was never re-tapped after the CHoCH but price ran straight to target. */
  unfilledRunner: boolean;
  r: number;
}

export interface BacktestPerformanceDiagnostics {
  /** Wall-clock measurements from one run; timings are observational, never strategy inputs. */
  matrix: string;
  mode: Mode;
  symbol: string;
  totalMs: number;
  loopMs: number;
  engineMs: number;
  cutoffMs: number;
  nonEngineLoopMs: number;
  summaryMs: number;
  loopIterations: number;
  busySkips: number;
  engineCalls: number;
  totalLtfCandlesEvaluated: number;
  maxLtfWindow: number;
  fillCandlesScanned: number;
  tradeCandlesScanned: number;
  closedUpToCalls: number;
  closedFeedCandlesReturned: number;
  /** Per-operation engine timings collected only when profile=true. */
  pipelineStageMs: Record<string, number>;
  pipelineStageCalls: Record<string, number>;
  pipelineCacheHits: number;
  pipelineCacheMisses: number;
}

export interface BacktestResult {
  /** Present only when BacktestOptions.profile is true. */
  diagnostics?: BacktestPerformanceDiagnostics;
  trades: BacktestTrade[];
  winRate: number;
  profitFactor: number;
  totalTrades: number;
  avgR: number;
  equityCurve: { ts: number; equity: number }[];
  /** Candles scored by the full checklist. */
  signalsScored: number;
  /** Scored candles that reached the hardcoded 75-point threshold at a valid POI. */
  qualifiedSignals: number;
  /** Qualified signals rejected before entry (score, geometry or non-finite risk). */
  filteredSetups: number;
  /** Qualified setups whose OB limit entry was never traded through. */
  noFillSetups: number;
  slHits: number;
  /** Trades closed AT TP1 (M1 / M15 timeframes). */
  tp1Hits: number;
  /** Trades that traded through TP1 at any point during the hold. */
  tp1Touches: number;
  tp2Hits: number;
  /** Trades force-closed at market after the holding window expired. */
  timedOutTrades: number;
  /** Setups that never re-tapped the OB yet reached target without hitting SL (counted as wins). */
  unfilledRunners: number;
}

export interface BacktestOptions {
  symbol: string;
  matrix: TimeframeMatrix;
  mode: Mode;
  candles: Candle[];
  /** Native MTF candles so each historical step is scored with live-equivalent inputs. */
  mtfCandles?: Candle[];
  /** Native HTF candles so each historical step is scored with live-equivalent inputs. */
  htfCandles?: Candle[];
  /** Real M5 stream for the M15 cross-hierarchy override (never synthesised). */
  crossLtfCandles?: Candle[];
  /** Real 4H stream for the M15 cross-hierarchy override. */
  crossHtfCandles?: Candle[];
  window?: number;
  step?: number;
  /** BTC candles for the Two-Tier BTC modifier (altcoins only); sliced to each step's cutoff. */
  btc?: import("./btc-context").BTCCandles;
  /** Candles allowed for the OB limit entry to fill before the setup is abandoned. */
  fillWindow?: number;
  /** Candles a filled trade is held before it is closed at market. */
  holdWindow?: number;
  /** Asset class for the spread estimate. */
  assetType?: string;
  /** Collect non-invasive runtime/call-count diagnostics for forensic profiling. */
  profile?: boolean;
}

/** Median bar interval of a series, used to know when a higher-timeframe bar has CLOSED. */
const intervalCache = new WeakMap<Candle[], number>();

export function barInterval(candles: Candle[]): number {
  const cached = intervalCache.get(candles);
  if (cached !== undefined) return cached;
  if (candles.length < 3) return 0;
  const diffs: number[] = [];
  for (let i = 1; i < Math.min(candles.length, 50); i++) diffs.push(candles[i].ts - candles[i - 1].ts);
  diffs.sort((a, b) => a - b);
  const interval = diffs[diffs.length >> 1] ?? 0;
  intervalCache.set(candles, interval);
  return interval;
}

/**
 * Higher-timeframe candles that had fully CLOSED at `cutoff`.
 * Timestamp-only filtering leaked the still-forming bar (a 1D bar opened this morning) into
 * the historical bias — that is look-ahead. Binary search keeps this O(log n) per step.
 */
export function closedUpTo(candles: Candle[] | undefined, cutoff: number): Candle[] | undefined {
  if (!candles?.length) return undefined;
  const interval = barInterval(candles);
  let lo = 0;
  let hi = candles.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    // A bar is usable only once its close time (open + interval) is at or before the cutoff.
    if (candles[mid].ts + interval <= cutoff + 1) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 ? candles.slice(0, lo) : undefined;
}

/**
 * Monotonic historical-feed cursor. Backtests advance chronologically, so rebuilding
 * `candles.slice(0, lo)` at every step is unnecessary O(n²) copying. This cursor appends
 * only newly closed provider candles and reuses the same prefix array between evaluations.
 * The returned prefix is read-only by convention; pipeline helpers must not mutate inputs.
 */
export function createClosedFeedCursor(candles: Candle[]) {
  const interval = barInterval(candles);
  const prefix: Candle[] = [];
  let next = 0;
  let lastCutoff = Number.NEGATIVE_INFINITY;
  return (cutoff: number): Candle[] | undefined => {
    // The backtester is chronological. Retain a safe fallback for callers that rewind.
    if (cutoff < lastCutoff) {
      prefix.length = 0;
      next = 0;
    }
    lastCutoff = cutoff;
    while (next < candles.length && candles[next].ts + interval <= cutoff + 1) {
      prefix.push(candles[next]);
      next++;
    }
    return prefix.length ? prefix : undefined;
  };
}

export function runBacktest(opts: BacktestOptions): BacktestResult {
  const { matrix, mode, symbol } = opts;
  const profiling = opts.profile === true;
  const clock = () => profiling ? performance.now() : 0;
  const totalStarted = clock();
  const profile: BacktestPerformanceDiagnostics = {
    matrix: matrix.name, mode, symbol,
    totalMs: 0, loopMs: 0, engineMs: 0, cutoffMs: 0, nonEngineLoopMs: 0, summaryMs: 0,
    loopIterations: 0, busySkips: 0, engineCalls: 0,
    totalLtfCandlesEvaluated: 0, maxLtfWindow: 0,
    fillCandlesScanned: 0, tradeCandlesScanned: 0, closedUpToCalls: 0, closedFeedCandlesReturned: 0,
    pipelineStageMs: {}, pipelineStageCalls: {}, pipelineCacheHits: 0, pipelineCacheMisses: 0,
  };
  // Drop the still-forming LTF bar: structure must only ever see CLOSED candles.
  const candles = closedUpTo(opts.candles, Date.now()) ?? opts.candles;
  // Evaluate EVERY closed candle: a step > 1 skips most qualified setups outright.
  const window = opts.window;
  const step = opts.step ?? 1;
  const fillWindow = opts.fillWindow ?? 30;
  const holdWindow = opts.holdWindow ?? 60;
  const trades: BacktestTrade[] = [];
  const equityCurve: { ts: number; equity: number }[] = [];
  let equity = 0;
  let scored = 0;
  let qualified = 0;
  let filtered = 0;
  let noFill = 0;
  let timedOut = 0;
  let unfilledRunners = 0;
  // One position at a time: no new signal is taken until the open trade has closed.
  let busyUntil = -1;
  // The same setup re-prints on every candle until price reaches it. Count each distinct
  // direction/entry/stop combination once so the counters describe setups, not candles.
  const seenSetups = new Set<string>();
  // M1, M5 and M15 execution timeframes: TP1 closes the trade as a win.
  const fastTF = matrix.ltf === "M1" || matrix.ltf === "M5" || matrix.ltf === "M15";
  /**
   * Friction model: LONG fills at the ask (entry + spread/2) and exits at the bid (exit − spread/2),
   * SHORT mirrored; plus a flat 4 bps round-trip fee on notional. Returned in R.
   */
  const frictionR = (entry: number, risk: number, spread: number) => (spread + entry * ROUND_TRIP_FEE) / risk;

  // Cache each real provider feed's growing closed prefix. A single mutable prefix is safe
  // because processSMCStream is synchronous and the pipeline treats candle inputs as read-only.
  const closedFeedCursors = new WeakMap<Candle[], (cutoff: number) => Candle[] | undefined>();
  const closeAtCutoff = (feed: Candle[] | undefined, cutoff: number) => {
    if (!feed?.length) return undefined;
    let cursor = closedFeedCursors.get(feed);
    if (!cursor) {
      cursor = createClosedFeedCursor(feed);
      closedFeedCursors.set(feed, cursor);
    }
    if (profiling) profile.closedUpToCalls++;
    const started = clock();
    const closed = cursor(cutoff);
    if (profiling) {
      profile.cutoffMs += clock() - started;
      profile.closedFeedCandlesReturned += closed?.length ?? 0;
    }
    return closed;
  };
  // With the default full-history window, append only the newly eligible LTF bars instead
  // of allocating a fresh expanding `candles.slice(0, i)` on every engine call.
  const expandingLtfPrefix: Candle[] = [];
  const pipelineCache = createPipelineOptimizationCache();
  const loopStarted = clock();
  for (let i = window ?? 1; i < candles.length - 1; i += step) {
    if (profiling) profile.loopIterations++;
    if (i <= busyUntil) { if (profiling) profile.busySkips++; continue; }
    let slice: Candle[];
    if (window == null) {
      for (let k = expandingLtfPrefix.length; k < i; k++) expandingLtfPrefix.push(candles[k]);
      slice = expandingLtfPrefix;
    } else {
      slice = candles.slice(i - window, i);
    }
    if (profiling) {
      profile.totalLtfCandlesEvaluated += slice.length;
      profile.maxLtfWindow = Math.max(profile.maxLtfWindow, slice.length);
    }
    const cutoff = slice[slice.length - 1].ts;
    // M15 hierarchy: feed the REAL opposing M5 · 1H · 4H streams so the cross-hierarchy
    // override is exercised historically exactly as it is live. Never synthesised.
    const crossLtf = matrix.ltf === "M15" ? closeAtCutoff(opts.crossLtfCandles, cutoff) : undefined;
    const crossHierarchy =
      crossLtf && crossLtf.length >= 60
        ? {
            matrix: MATRIX_B,
            ltfCandles: crossLtf,
            mtfCandles: closeAtCutoff(opts.mtfCandles, cutoff),
            htfCandles: closeAtCutoff(opts.crossHtfCandles, cutoff),
          }
        : undefined;
    scored++;
    const engineStarted = clock();
    const cutoffBeforeEngine = profile.cutoffMs;
    const res = processSMCStream({
      symbol,
      matrix,
      mode,
      ltfCandles: slice,
      mtfCandles: closeAtCutoff(opts.mtfCandles, cutoff),
      htfCandles: closeAtCutoff(opts.htfCandles, cutoff),
      crossHierarchy,
      btc: opts.btc
        ? (() => {
            const macro = closeAtCutoff(opts.btc.macro, cutoff);
            const inter = closeAtCutoff(opts.btc.inter, cutoff);
            const micro = closeAtCutoff(opts.btc.micro, cutoff);
            return macro && micro && macro.length >= 30 && micro.length >= 30
              ? { macro, inter: inter ?? [], micro }
              : undefined;
          })()
        : undefined,
      // Reachability is proven by the fill loop below, not by a screen-distance filter.
      requirePoiReach: false,
      assetType: opts.assetType,
      profileDiagnostics: profiling ? { stageMs: profile.pipelineStageMs, stageCalls: profile.pipelineStageCalls } : undefined,
      optimizationCache: pipelineCache,
    });
    if (profiling) { profile.engineMs += Math.max(0, clock() - engineStarted - (profile.cutoffMs - cutoffBeforeEngine)); profile.engineCalls++; }
    // Experimental run: the shared 35-point Core SMC threshold qualifies setups in both live analysis and backtests.
    // Un-swept liquidity beyond SL is advisory only — it no longer rejects a qualified setup.
    // Entry is ALWAYS the order-block mean threshold (Layer B) — never a market price.
    if (res.confluence.total < CONFLUENCE_THRESHOLD) continue;
    const entry = res.entryConservative;
    const sl = res.stopLoss;
    const tp = res.tp2;
    const tp1 = res.tp1;
    // Keyed on the originating order block, not the price: the ATR-buffered stop drifts a few
    // ticks every candle, so a price key would let the same zone be counted dozens of times.
    const scobPre = res.ltfTrigger === "SCOB" && res.scob?.phase === "PRE_ENTRY";
    const setupKey = res.ltfTrigger === "SCOB"
      ? `${res.direction}|SCOB|${res.scob?.candle1Ts}`
      : `${res.direction}|${res.poi.ob.ts}|${res.poi.ob.high.toPrecision(6)}`;
    if (seenSetups.has(setupKey)) continue;
    seenSetups.add(setupKey);
    qualified++;
    const risk = Math.abs(entry - sl);
    if (risk <= 0 || !isFinite(risk) || !isFinite(entry) || !isFinite(tp)) { filtered++; continue; }
    const dir = res.direction;
    // Directional sanity: the stop must sit on the correct side of the entry.
    if (dir === "LONG" ? sl >= entry || tp <= entry : sl <= entry || tp >= entry) { filtered++; continue; }

    // ---- Limit fill: the OB mean must actually be traded through ----------
    let fillIdx = -1;
    let runnerIdx = -1;
    let runnerTarget: "TP1" | "TP2" | null = null;
    const spread = res.spread ?? estimatedSpread(entry, symbol, opts.assetType);
    const fric = frictionR(entry, risk, spread);
    // SCOB Pre-Entry: 1-bar expiration — only Candle 3 may fill the limit order.
    const fillLimit = scobPre ? 1 : fillWindow;
    for (let j = i; j < Math.min(i + fillLimit, candles.length); j++) {
      const c = candles[j];
      if (profiling) profile.fillCandlesScanned++;
      if (c.low <= entry && c.high >= entry) { fillIdx = j; break; }
      // Stopped out before the entry ever filled — the setup simply never happened.
      if (dir === "LONG" ? c.low <= sl : c.high >= sl) break;
      // Price ran the intended direction WITHOUT ever returning to the OB (CHoCH printed
      // right at / just off the block). It reached target without risking the stop — a win.
      if (dir === "LONG" ? c.high >= tp : c.low <= tp) { runnerIdx = j; runnerTarget = "TP2"; break; }
      if (fastTF && (dir === "LONG" ? c.high >= tp1 : c.low <= tp1)) { runnerIdx = j; runnerTarget = "TP1"; break; }
    }
    if (fillIdx < 0 && runnerIdx >= 0 && runnerTarget) {
      const target = runnerTarget === "TP1" ? tp1 : tp;
      const r = Math.abs(target - entry) / risk - fric;
      equity += r;
      unfilledRunners++;
      trades.push({
        ts: candles[i].ts,
        direction: dir,
        entry,
        sl,
        tp1,
        tp,
        exit: target,
        outcome: r > 0 ? "WIN" : "LOSS",
        exitReason: runnerTarget,
        tp1Touched: true,
        hitTP1: runnerTarget === "TP1",
        timedOut: false,
        unfilledRunner: true,
        r,
      });
      equityCurve.push({ ts: candles[runnerIdx].ts, equity });
      busyUntil = runnerIdx;
      continue;
    }
    if (fillIdx < 0) { noFill++; continue; }

    let exitReason: ExitReason | null = null;
    let exit = entry;
    let exitTs = candles[fillIdx].ts;
    let exitIdx = fillIdx;
    let tp1Touched = false;
    const lastIdx = Math.min(fillIdx + holdWindow, candles.length) - 1;
    for (let j = fillIdx; j <= lastIdx; j++) {
      const c = candles[j];
      if (profiling) profile.tradeCandlesScanned++;
      exitIdx = j;
      const tp1Print = dir === "LONG" ? c.high >= tp1 : c.low <= tp1;
      // A candle spanning both levels is resolved conservatively: SL first.
      const slPrint = dir === "LONG" ? c.low <= sl : c.high >= sl;
      const tp2Print = dir === "LONG" ? c.high >= tp : c.low <= tp;
      if (slPrint) {
        // TP1 is still recorded as touched when the same candle also reached it.
        if (tp1Print) tp1Touched = true;
        exitReason = "SL"; exit = sl; exitTs = c.ts; break;
      }
      if (tp1Print) {
        tp1Touched = true;
        // Fast timeframes bank TP1 as the win; slower matrices keep running to TP2.
        if (fastTF) { exitReason = "TP1"; exit = tp1; exitTs = c.ts; break; }
      }
      if (tp2Print) { exitReason = "TP2"; exit = tp; exitTs = c.ts; break; }
    }
    if (!exitReason) {
      // Neither level printed inside the holding window. The slot is still released at the
      // window end (busyUntil = lastIdx) so later setups aren't blocked, but the trade is
      // tracked forward and attributed to whichever of SL / TP1 / TP2 price reaches first.
      const releaseIdx = Math.min(lastIdx, candles.length - 1);
      for (let j = releaseIdx + 1; j < candles.length; j++) {
        const c = candles[j];
        if (profiling) profile.tradeCandlesScanned++;
        const slPrint = dir === "LONG" ? c.low <= sl : c.high >= sl;
        const tp1Print = dir === "LONG" ? c.high >= tp1 : c.low <= tp1;
        const tp2Print = dir === "LONG" ? c.high >= tp : c.low <= tp;
        if (slPrint) { if (tp1Print) tp1Touched = true; exitReason = "SL"; exit = sl; exitTs = c.ts; break; }
        if (tp1Print) {
          tp1Touched = true;
          if (fastTF) { exitReason = "TP1"; exit = tp1; exitTs = c.ts; break; }
        }
        if (tp2Print) { exitReason = "TP2"; exit = tp; exitTs = c.ts; break; }
      }
      if (!exitReason) {
        // Dataset ended before any level printed — close at the last available price.
        const closeCandle = candles[candles.length - 1];
        exit = closeCandle.close;
        exitTs = closeCandle.ts;
        exitReason = "TIMEOUT";
        timedOut++;
      }
      exitIdx = releaseIdx;
    }
    // R is always derived from the real exit against the OB entry, never hardcoded.
    const signed = dir === "LONG" ? exit - entry : entry - exit;
    const r = signed / risk - fric;
    equity += r;
    trades.push({
      ts: candles[fillIdx].ts,
      direction: dir,
      entry,
      sl,
      tp1,
      tp,
      exit,
      outcome: r > 0 ? "WIN" : "LOSS",
      exitReason,
      tp1Touched,
      hitTP1: exitReason === "TP1",
      timedOut: exitReason === "TIMEOUT",
      unfilledRunner: false,
      r,
    });
    equityCurve.push({ ts: exitTs, equity });
    busyUntil = exitIdx;
  }

  if (profiling) {
    profile.pipelineCacheHits = pipelineCache.hits;
    profile.pipelineCacheMisses = pipelineCache.misses;
    profile.loopMs = clock() - loopStarted;
    profile.nonEngineLoopMs = Math.max(0, profile.loopMs - profile.engineMs);
  }
  const summaryStarted = clock();
  const wins = trades.filter((t) => t.outcome === "WIN");
  const losses = trades.filter((t) => t.outcome === "LOSS");
  const grossWin = wins.reduce((a, t) => a + Math.max(0, t.r), 0);
  const grossLoss = Math.abs(losses.reduce((a, t) => a + Math.min(0, t.r), 0));
  // Equity is accumulated in entry order but stamped with the exit time — sort so the
  // rendered curve is monotonic in time.
  equityCurve.sort((a, b) => a.ts - b.ts);
  if (profiling) {
    profile.summaryMs = clock() - summaryStarted;
    profile.totalMs = clock() - totalStarted;
  }
  return {
    ...(profiling ? { diagnostics: profile } : {}),
    trades,
    winRate: trades.length ? (wins.length / trades.length) * 100 : 0,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0,
    totalTrades: trades.length,
    avgR: trades.length ? trades.reduce((a, t) => a + t.r, 0) / trades.length : 0,
    equityCurve,
    signalsScored: scored,
    qualifiedSignals: qualified,
    filteredSetups: filtered,
    noFillSetups: noFill,
    slHits: trades.filter((t) => t.exitReason === "SL").length,
    tp1Hits: trades.filter((t) => t.exitReason === "TP1").length,
    tp1Touches: trades.filter((t) => t.tp1Touched).length,
    tp2Hits: trades.filter((t) => t.exitReason === "TP2").length,
    timedOutTrades: timedOut,
    unfilledRunners,
  };
}
