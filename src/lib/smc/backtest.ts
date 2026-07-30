import type { Candle, Mode, TimeframeMatrix } from "./types";
import { processSMCStream } from "./pipeline";
import { MATRIX_B, aggregateCandles, tfRatio } from "./matrix";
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
}

export interface BacktestOptions {
  symbol: string;
  matrix: TimeframeMatrix;
  mode: Mode;
  candles: Candle[];
  window?: number;
  step?: number;
}

export function runBacktest(opts: BacktestOptions): BacktestResult {
  const { candles, matrix, mode, symbol } = opts;
  const window = opts.window ?? 120;
  const step = opts.step ?? 4;
  const trades: BacktestTrade[] = [];
  const equityCurve: { ts: number; equity: number }[] = [];
  let equity = 0;
  let filtered = 0;
  // M1 and M15 execution timeframes: no un-swept liquidity beyond SL, and TP1 counts as a win.
  const fastTF = matrix.ltf === "M1" || matrix.ltf === "M15";

  for (let i = window; i < candles.length - 20; i += step) {
    const slice = candles.slice(i - window, i);
    // M15 hierarchy: feed the opposing M5 · 1H · 4H hierarchy so the cross-hierarchy
    // override is exercised historically exactly as it is live.
    const crossHierarchy =
      matrix.ltf === "M15"
        ? {
            matrix: MATRIX_B,
            ltfCandles: slice,
            mtfCandles: aggregateCandles(slice, tfRatio("M15", "1H")),
            htfCandles: aggregateCandles(slice, tfRatio("M15", "4H")),
          }
        : undefined;
    const res = processSMCStream({ symbol, matrix, mode, ltfCandles: slice, crossHierarchy });
    // Backtest ALWAYS enforces the hardcoded 75-point matrix rule — never a live/user threshold.
    if (res.confluence.total < CONFLUENCE_THRESHOLD) { filtered++; continue; }
    // M1/M15: reject any setup that still has un-swept liquidity pools beyond the stop loss.
    if (fastTF && res.unsweptPools > 0) { filtered++; continue; }
    const entry = res.entryConservative;
    const sl = res.stopLoss;
    const tp = res.tp2;
    const tp1 = res.tp1;
    const risk = Math.abs(entry - sl);
    if (risk <= 0 || !isFinite(risk)) continue;
    const dir = res.direction;
    let outcome: "WIN" | "LOSS" | null = null;
    let exit = entry;
    let exitTs = candles[i].ts;
    let hitTP1 = false;
    for (let j = i; j < Math.min(i + 60, candles.length); j++) {
      const c = candles[j];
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
    if (!outcome) continue;
    const r = outcome === "WIN" ? Math.abs(exit - entry) / risk : -1;
    equity += r;
    trades.push({ ts: candles[i].ts, direction: dir, entry, sl, tp, exit, outcome, hitTP1, r });
    equityCurve.push({ ts: exitTs, equity });
  }

  const wins = trades.filter((t) => t.outcome === "WIN");
  const losses = trades.filter((t) => t.outcome === "LOSS");
  const grossWin = wins.reduce((a, t) => a + t.r, 0);
  const grossLoss = Math.abs(losses.reduce((a, t) => a + t.r, 0));
  return {
    trades,
    winRate: trades.length ? (wins.length / trades.length) * 100 : 0,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0,
    totalTrades: trades.length,
    avgR: trades.length ? trades.reduce((a, t) => a + t.r, 0) / trades.length : 0,
    equityCurve,
    filteredSetups: filtered,
    tp1Hits: trades.filter((t) => t.hitTP1).length,
  };
}