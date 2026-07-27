import type { Candle, Mode, TimeframeMatrix } from "./types";
import { processSMCStream } from "./pipeline";
import { CONFLUENCE_THRESHOLD } from "./confluence";

export interface BacktestTrade {
  ts: number;
  direction: "LONG" | "SHORT";
  entry: number;
  sl: number;
  tp: number;
  exit: number;
  outcome: "WIN" | "LOSS";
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

  for (let i = window; i < candles.length - 20; i += step) {
    const slice = candles.slice(i - window, i);
    const res = processSMCStream({ symbol, matrix, mode, ltfCandles: slice });
    // Backtest ALWAYS enforces the hardcoded 75-point matrix rule — never a live/user threshold.
    if (res.confluence.total < CONFLUENCE_THRESHOLD) { filtered++; continue; }
    const entry = res.entryConservative;
    const sl = res.stopLoss;
    const tp = res.tp2;
    const risk = Math.abs(entry - sl);
    if (risk <= 0 || !isFinite(risk)) continue;
    const dir = res.direction;
    let outcome: "WIN" | "LOSS" | null = null;
    let exit = entry;
    let exitTs = candles[i].ts;
    for (let j = i; j < Math.min(i + 60, candles.length); j++) {
      const c = candles[j];
      if (dir === "LONG") {
        if (c.low <= sl) { outcome = "LOSS"; exit = sl; exitTs = c.ts; break; }
        if (c.high >= tp) { outcome = "WIN"; exit = tp; exitTs = c.ts; break; }
      } else {
        if (c.high >= sl) { outcome = "LOSS"; exit = sl; exitTs = c.ts; break; }
        if (c.low <= tp) { outcome = "WIN"; exit = tp; exitTs = c.ts; break; }
      }
    }
    if (!outcome) continue;
    const r = outcome === "WIN" ? Math.abs(tp - entry) / risk : -1;
    equity += r;
    trades.push({ ts: candles[i].ts, direction: dir, entry, sl, tp, exit, outcome, r });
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
  };
}