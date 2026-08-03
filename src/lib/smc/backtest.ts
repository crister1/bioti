import type { Candle, Mode, TimeframeMatrix } from "./types";
import { processSMCStream } from "./pipeline";
import { MATRIX_B } from "./matrix";
import { CONFLUENCE_THRESHOLD } from "./confluence";

export interface BacktestTrade {
  ts: number;
  direction: "LONG" | "SHORT";
  entry: number;
  sl: number;
  tp: number;
  exit: number;
  outcome: "WIN" | "LOSS";
  /** True when the win came from TP1 (M1 / M15 fast-target rule). */
  hitTP1: boolean;
  /** True when neither SL nor TP printed inside the holding window (closed at market). */
  timedOut: boolean;
  /** True when the limit was already passed and the signal was executed at market. */
  marketFill: boolean;
  r: number;
}

export interface BacktestResult {
  trades: BacktestTrade[];
  winRate: number;
  profitFactor: number;
  totalTrades: number;
  avgR: number;
  equityCurve: { ts: number; equity: number }[];
  filteredSetups: number;
  /** Trades closed as a win at TP1 (M1 / M15 timeframes). */
  tp1Hits: number;
  /** Qualified setups whose limit entry was never traded through. */
  noFillSetups: number;
  /** Trades force-closed at market after the holding window expired. */
  timedOutTrades: number;
  /** Trades entered at market because price had already traded through the limit. */
  marketFills: number;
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
  /** Candles allowed for the limit entry to fill before the setup is abandoned. */
  fillWindow?: number;
  /** Candles a filled trade is held before it is closed at market. */
  holdWindow?: number;
  /**
   * When true (default) a qualified setup whose limit price has already been passed is
   * executed at the signal candle open — exactly what the analysis card instructs when it
   * flips to "Execution Triggered". Set false to only ever count resting limit fills.
   */
  allowMarketFill?: boolean;
}

/**
 * Candles at or before `cutoff` — keeps every timeframe strictly free of look-ahead.
 * Binary search + slice: the old per-step `.filter()` was O(n) over every higher-timeframe
 * array on every candle, which is what made the chart page hang on deep histories.
 */
function upTo(candles: Candle[] | undefined, cutoff: number): Candle[] | undefined {
  if (!candles?.length) return undefined;
  let lo = 0;
  let hi = candles.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].ts <= cutoff) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 ? candles.slice(0, lo) : undefined;
}

export function runBacktest(opts: BacktestOptions): BacktestResult {
  const { candles, matrix, mode, symbol } = opts;
  // Evaluate EVERY closed candle: a step > 1 skips most qualified setups outright, which is
  // why the engine used to report dozens of filtered setups and zero trades.
  const window = opts.window ?? 200;
  const step = opts.step ?? 1;
  const fillWindow = opts.fillWindow ?? 20;
  const holdWindow = opts.holdWindow ?? 60;
  const allowMarketFill = opts.allowMarketFill ?? true;
  const trades: BacktestTrade[] = [];
  const equityCurve: { ts: number; equity: number }[] = [];
  let equity = 0;
  let filtered = 0;
  let noFill = 0;
  let timedOut = 0;
  let marketFills = 0;
  // One position at a time: no new signal is taken until the open trade has closed.
  let busyUntil = -1;
  // M1 and M15 execution timeframes: no un-swept liquidity beyond SL, and TP1 counts as a win.
  const fastTF = matrix.ltf === "M1" || matrix.ltf === "M15";

  for (let i = window; i < candles.length - 5; i += step) {
    if (i <= busyUntil) continue;
    const slice = candles.slice(i - window, i);
    const cutoff = slice[slice.length - 1].ts;
    // M15 hierarchy: feed the REAL opposing M5 · 1H · 4H streams so the cross-hierarchy
    // override is exercised historically exactly as it is live. Never synthesised.
    const crossLtf = matrix.ltf === "M15" ? upTo(opts.crossLtfCandles, cutoff) : undefined;
    const crossHierarchy =
      crossLtf && crossLtf.length >= 60
        ? {
            matrix: MATRIX_B,
            ltfCandles: crossLtf,
            mtfCandles: upTo(opts.mtfCandles, cutoff),
            htfCandles: upTo(opts.crossHtfCandles, cutoff),
          }
        : undefined;
    const res = processSMCStream({
      symbol,
      matrix,
      mode,
      ltfCandles: slice,
      mtfCandles: upTo(opts.mtfCandles, cutoff),
      htfCandles: upTo(opts.htfCandles, cutoff),
      crossHierarchy,
    });
    // Backtest ALWAYS enforces the hardcoded 75-point matrix rule — never a live/user threshold.
    if (res.confluence.total < CONFLUENCE_THRESHOLD) { filtered++; continue; }
    // Un-swept liquidity beyond SL is advisory only — it no longer rejects a qualified setup.
    const entry = res.entryConservative;
    const sl = res.stopLoss;
    const tp = res.tp2;
    const tp1 = res.tp1;
    const risk = Math.abs(entry - sl);
    if (risk <= 0 || !isFinite(risk)) continue;
    const dir = res.direction;
    // Directional sanity: the stop must sit on the correct side of the entry.
    if (dir === "LONG" ? sl >= entry || tp <= entry : sl <= entry || tp >= entry) { filtered++; continue; }

    // ---- Limit fill: the entry must actually be traded through ------------
    let fillIdx = -1;
    let fillPrice = entry;
    let usedMarketFill = false;
    for (let j = i; j < Math.min(i + fillWindow, candles.length); j++) {
      const c = candles[j];
      if (c.low <= entry && c.high >= entry) { fillIdx = j; break; }
      // Stopped out before the entry ever filled — the setup simply never happened.
      if (dir === "LONG" ? c.low <= sl : c.high >= sl) break;
    }
    if (fillIdx < 0) {
      // Price already ran past the limit: the live card says "Execution Triggered", so the
      // backtest must take the same trade at market instead of silently dropping it.
      const signalPx = candles[i - 1]?.close ?? candles[i].open;
      const passed = dir === "LONG" ? signalPx > entry : signalPx < entry;
      if (allowMarketFill && passed) {
        fillIdx = i;
        fillPrice = candles[i].open;
        usedMarketFill = true;
        marketFills++;
      } else {
        noFill++;
        continue;
      }
    }
    // Risk and direction sanity are re-checked against the price actually paid.
    const filledRisk = Math.abs(fillPrice - sl);
    if (filledRisk <= 0 || !isFinite(filledRisk)) { noFill++; continue; }
    if (dir === "LONG" ? sl >= fillPrice || tp <= fillPrice : sl <= fillPrice || tp >= fillPrice) { filtered++; continue; }

    let outcome: "WIN" | "LOSS" | null = null;
    let exit = fillPrice;
    let exitTs = candles[fillIdx].ts;
    let exitIdx = fillIdx;
    let hitTP1 = false;
    let wasTimedOut = false;
    const lastIdx = Math.min(fillIdx + holdWindow, candles.length) - 1;
    for (let j = fillIdx; j <= lastIdx; j++) {
      const c = candles[j];
      exitIdx = j;
      // A candle spanning both levels is resolved conservatively: SL first.
      if (dir === "LONG") {
        if (c.low <= sl) { outcome = "LOSS"; exit = sl; exitTs = c.ts; break; }
        if (fastTF && c.high >= tp1) { outcome = "WIN"; hitTP1 = true; exit = tp1; exitTs = c.ts; break; }
        if (c.high >= tp) { outcome = "WIN"; exit = tp; exitTs = c.ts; break; }
      } else {
        if (c.high >= sl) { outcome = "LOSS"; exit = sl; exitTs = c.ts; break; }
        if (fastTF && c.low <= tp1) { outcome = "WIN"; hitTP1 = true; exit = tp1; exitTs = c.ts; break; }
        if (c.low <= tp) { outcome = "WIN"; exit = tp; exitTs = c.ts; break; }
      }
    }
    if (!outcome) {
      // Neither level printed inside the holding window — close at market, don't discard.
      const closeCandle = candles[Math.min(lastIdx, candles.length - 1)];
      exit = closeCandle.close;
      exitTs = closeCandle.ts;
      exitIdx = Math.min(lastIdx, candles.length - 1);
      wasTimedOut = true;
      timedOut++;
      const move = dir === "LONG" ? exit - fillPrice : fillPrice - exit;
      outcome = move > 0 ? "WIN" : "LOSS";
    }
    // R is always derived from the real exit, never hardcoded.
    const signed = dir === "LONG" ? exit - fillPrice : fillPrice - exit;
    const r = signed / filledRisk;
    equity += r;
    trades.push({ ts: candles[fillIdx].ts, direction: dir, entry: fillPrice, sl, tp, exit, outcome, hitTP1, timedOut: wasTimedOut, marketFill: usedMarketFill, r });
    equityCurve.push({ ts: exitTs, equity });
    busyUntil = exitIdx;
  }

  const wins = trades.filter((t) => t.outcome === "WIN");
  const losses = trades.filter((t) => t.outcome === "LOSS");
  const grossWin = wins.reduce((a, t) => a + Math.max(0, t.r), 0);
  const grossLoss = Math.abs(losses.reduce((a, t) => a + Math.min(0, t.r), 0));
  // Equity is accumulated in entry order but stamped with the exit time — sort so the
  // rendered curve is monotonic in time.
  equityCurve.sort((a, b) => a.ts - b.ts);
  return {
    trades,
    winRate: trades.length ? (wins.length / trades.length) * 100 : 0,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0,
    totalTrades: trades.length,
    avgR: trades.length ? trades.reduce((a, t) => a + t.r, 0) / trades.length : 0,
    equityCurve,
    filteredSetups: filtered,
    tp1Hits: trades.filter((t) => t.hitTP1).length,
    noFillSetups: noFill,
    timedOutTrades: timedOut,
    marketFills,
  };
}