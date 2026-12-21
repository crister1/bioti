import type { BacktestResult } from "./backtest";
import type { Candle } from "./types";

export interface BacktestSnapshotStream {
  timeframe: string;
  provider: string;
  candles: Candle[];
}

/** Stable, deterministic identity for the exact provider-native candle snapshot. */
export function buildBacktestSnapshotId(input: {
  symbol: string;
  matrix: string;
  streams: BacktestSnapshotStream[];
}): string {
  let hash = 0x811c9dc5;
  const feed = (value: string) => {
    for (let i = 0; i < value.length; i++) {
      hash ^= value.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
  };
  feed(input.symbol);
  feed(input.matrix);
  for (const stream of input.streams) {
    feed(stream.timeframe);
    feed(stream.provider);
    for (const candle of stream.candles) {
      feed([candle.ts, candle.open, candle.high, candle.low, candle.close, candle.volume ?? 0].join(","));
      feed(";");
    }
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export interface ControlledComparisonReport {
  method: "SAME_NATIVE_SNAPSHOT";
  snapshotId: string;
  symbol: string;
  matrix: string;
  provider: string;
  from: number;
  to: number;
  baseline: { mode: "strict"; trades: number; winRate: number; profitFactor: number; avgR: number; netR: number; maxDrawdownR: number };
  candidate: { mode: "frequency"; trades: number; winRate: number; profitFactor: number; avgR: number; netR: number; maxDrawdownR: number };
  delta: { trades: number; winRate: number; profitFactor: number; avgR: number; netR: number; maxDrawdownR: number };
  caveat: string;
}

function metrics(result: BacktestResult) {
  let peak = 0;
  let maxDrawdownR = 0;
  for (const point of result.equityCurve) {
    peak = Math.max(peak, point.equity);
    maxDrawdownR = Math.max(maxDrawdownR, peak - point.equity);
  }
  return {
    trades: result.totalTrades,
    winRate: result.winRate,
    profitFactor: Number.isFinite(result.profitFactor) ? result.profitFactor : result.profitFactor === Infinity ? null : 0,
    avgR: result.avgR,
    netR: result.trades.reduce((sum, trade) => sum + (Number.isFinite(trade.r) ? trade.r : 0), 0),
    maxDrawdownR,
  };
}

/** Refuses comparisons unless both variants were evaluated on the exact same snapshot. */
export function buildControlledComparisonReport(input: {
  snapshotId: string;
  baselineSnapshotId: string;
  candidateSnapshotId: string;
  symbol: string;
  matrix: string;
  provider: string;
  from: number;
  to: number;
  strict: BacktestResult;
  frequency: BacktestResult;
}): ControlledComparisonReport {
  if (!input.snapshotId || input.snapshotId !== input.baselineSnapshotId || input.snapshotId !== input.candidateSnapshotId) {
    throw new Error("Controlled comparison refused: Strict and Frequency results do not share the exact same native candle snapshot.");
  }
  if (!input.provider || input.provider === "none" || !Number.isFinite(input.from) || !Number.isFinite(input.to) || input.to <= input.from) {
    throw new Error("Controlled comparison refused: provider identity or shared history window is invalid.");
  }
  const baseline = metrics(input.strict);
  const candidate = metrics(input.frequency);
  const safe = (value: number | null) => value ?? 0;
  return {
    method: "SAME_NATIVE_SNAPSHOT",
    snapshotId: input.snapshotId,
    symbol: input.symbol,
    matrix: input.matrix,
    provider: input.provider,
    from: input.from,
    to: input.to,
    baseline: { mode: "strict", ...baseline, profitFactor: safe(baseline.profitFactor) },
    candidate: { mode: "frequency", ...candidate, profitFactor: safe(candidate.profitFactor) },
    delta: {
      trades: candidate.trades - baseline.trades,
      winRate: candidate.winRate - baseline.winRate,
      profitFactor: safe(candidate.profitFactor) - safe(baseline.profitFactor),
      avgR: candidate.avgR - baseline.avgR,
      netR: candidate.netR - baseline.netR,
      maxDrawdownR: candidate.maxDrawdownR - baseline.maxDrawdownR,
    },
    caveat: "This is a controlled Strict-versus-Frequency mode comparison, not a before-versus-after comparison of engine source revisions and not out-of-sample proof.",
  };
}
