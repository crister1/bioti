import type { BacktestTrade } from "./backtest";

export interface TradeGroupStats {
  key: string;
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  netR: number;
  avgR: number;
  profitFactor: number;
  stopLosses: number;
  tp1Exits: number;
  tp2Exits: number;
  timeouts: number;
}

export interface BacktestDiagnostics {
  byLtfModel: TradeGroupStats[];
  byHtfBias: TradeGroupStats[];
  byMarketRegime: TradeGroupStats[];
  byPoiTrack: TradeGroupStats[];
  byExitReason: TradeGroupStats[];
  negativeNetTrades: BacktestTrade[];
  costHeavyTrades: BacktestTrade[];
}

function groupStats(trades: BacktestTrade[], keyOf: (trade: BacktestTrade) => string): TradeGroupStats[] {
  const groups = new Map<string, BacktestTrade[]>();
  for (const trade of trades) {
    const key = keyOf(trade);
    const bucket = groups.get(key) ?? [];
    bucket.push(trade);
    groups.set(key, bucket);
  }
  return [...groups.entries()].map(([key, bucket]) => {
    // TP1 touch determines the strategy's win/loss classification; net R remains
    // the source of truth for realized economics and profit-factor calculations.
    const wins = bucket.filter((t) => t.tp1Touched || (Number.isFinite(t.r) && t.r > 0));
    const losses = bucket.filter((t) => !t.tp1Touched && (!Number.isFinite(t.r) || t.r <= 0));
    const grossWin = bucket.reduce((sum, t) => sum + Math.max(0, Number.isFinite(t.r) ? t.r : 0), 0);
    const grossLoss = Math.abs(bucket.reduce((sum, t) => sum + Math.min(0, Number.isFinite(t.r) ? t.r : 0), 0));
    const netR = bucket.reduce((sum, t) => sum + (Number.isFinite(t.r) ? t.r : 0), 0);
    return {
      key,
      trades: bucket.length,
      wins: wins.length,
      losses: losses.length,
      winRate: bucket.length ? (wins.length / bucket.length) * 100 : 0,
      netR,
      avgR: bucket.length ? netR / bucket.length : 0,
      profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0,
      stopLosses: bucket.filter((t) => t.exitReason === "SL").length,
      tp1Exits: bucket.filter((t) => t.exitReason === "TP1").length,
      tp2Exits: bucket.filter((t) => t.exitReason === "TP2").length,
      timeouts: bucket.filter((t) => t.exitReason === "TIMEOUT").length,
    };
  }).sort((a, b) => b.netR - a.netR);
}

/** Segment results so losing confirmation models, bias reads and POI tracks are visible. */
export function diagnoseBacktestTrades(trades: BacktestTrade[]): BacktestDiagnostics {
  return {
    byLtfModel: groupStats(trades, (t) => t.ltfModel ?? "UNKNOWN"),
    byHtfBias: groupStats(trades, (t) => t.htfBias ?? "UNKNOWN"),
    byMarketRegime: groupStats(trades, (t) => t.marketRegime?.regime ?? "UNKNOWN"),
    byPoiTrack: groupStats(trades, (t) => t.poiTrack ?? "UNKNOWN"),
    byExitReason: groupStats(trades, (t) => t.exitReason),
    negativeNetTrades: trades.filter((t) => !Number.isFinite(t.r) || t.r <= 0),
    costHeavyTrades: trades.filter((t) =>
      Number.isFinite(t.frictionR) && Number.isFinite(t.grossTargetR) &&
      t.grossTargetR! > 0 && t.frictionR! / t.grossTargetR! >= 0.1
    ),
  };
}
