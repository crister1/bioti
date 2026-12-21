import type { BacktestResult, BacktestTrade } from "./backtest";

/** A validation plan is registered before its first eligible signal exists. */
export interface OutOfSamplePlan {
  version: 1;
  registeredAt: number;
  symbol: string;
  matrix: string;
  provider: string;
  modes: readonly ["strict", "frequency"];
  minimumResolvedTrades: number;
}

export interface OutOfSampleMetrics {
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  profitFactor: number | null;
  netR: number;
  averageR: number;
  maxDrawdownR: number;
}

export interface OutOfSampleReport {
  status: "INSUFFICIENT_DATA" | "VALIDATED_SAMPLE";
  plan: OutOfSamplePlan;
  from: number;
  to: number;
  strict: OutOfSampleMetrics;
  frequency: OutOfSampleMetrics;
  eligibleResolvedTrades: number;
  excludedBeforeRegistration: number;
  excludedUnresolvedOrAfterWindow: number;
  caveat: string;
}

export function createOutOfSamplePlan(input: {
  registeredAt: number;
  symbol: string;
  matrix: string;
  provider: string;
  minimumResolvedTrades?: number;
}): OutOfSamplePlan {
  if (!Number.isFinite(input.registeredAt) || input.registeredAt <= 0 || !input.symbol.trim() || !input.matrix.trim() || !input.provider.trim() || input.provider === "none") {
    throw new Error("Out-of-sample plan requires a valid registration time, symbol, matrix and provider.");
  }
  const minimumResolvedTrades = input.minimumResolvedTrades ?? 30;
  if (!Number.isInteger(minimumResolvedTrades) || minimumResolvedTrades < 30) {
    throw new Error("Out-of-sample validation requires at least 30 resolved trades.");
  }
  return {
    version: 1,
    registeredAt: input.registeredAt,
    symbol: input.symbol,
    matrix: input.matrix,
    provider: input.provider,
    modes: ["strict", "frequency"],
    minimumResolvedTrades,
  };
}

function metrics(trades: BacktestTrade[]): OutOfSampleMetrics {
  const sorted = [...trades].sort((a, b) => a.resolvedTs! - b.resolvedTs!);
  const wins = sorted.filter(t => Number.isFinite(t.r) && t.r > 0);
  const losses = sorted.filter(t => !Number.isFinite(t.r) || t.r <= 0);
  const grossWin = wins.reduce((sum, t) => sum + t.r, 0);
  const grossLoss = Math.abs(losses.reduce((sum, t) => sum + Math.min(0, t.r), 0));
  let equity = 0, peak = 0, maxDrawdownR = 0;
  for (const trade of sorted) {
    equity += Number.isFinite(trade.r) ? trade.r : 0;
    peak = Math.max(peak, equity);
    maxDrawdownR = Math.max(maxDrawdownR, peak - equity);
  }
  return {
    trades: sorted.length,
    wins: wins.length,
    losses: losses.length,
    winRate: sorted.length ? wins.length / sorted.length * 100 : 0,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? null : 0,
    netR: sorted.reduce((sum, t) => sum + (Number.isFinite(t.r) ? t.r : 0), 0),
    averageR: sorted.length ? sorted.reduce((sum, t) => sum + t.r, 0) / sorted.length : 0,
    maxDrawdownR,
  };
}

/** Only outcomes both signalled and fully resolved inside the preregistered future window count. */
export function buildOutOfSampleReport(input: {
  plan: OutOfSamplePlan;
  provider: string;
  from: number;
  to: number;
  strict: BacktestResult;
  frequency: BacktestResult;
}): OutOfSampleReport {
  const { plan } = input;
  if (input.provider !== plan.provider) throw new Error("Out-of-sample provider differs from the preregistered provider.");
  if (!Number.isFinite(input.from) || !Number.isFinite(input.to) || input.to <= input.from || input.from < plan.registeredAt) {
    throw new Error("Out-of-sample window must begin at or after plan registration and have positive duration.");
  }
  const all = [...input.strict.trades, ...input.frequency.trades];
  const eligible = (trades: BacktestTrade[]) => trades.filter(t =>
    Number.isFinite(t.signalTs) && Number.isFinite(t.resolvedTs) &&
    t.signalTs! >= plan.registeredAt && t.signalTs! >= input.from &&
    t.resolvedTs! > t.signalTs! && t.resolvedTs! <= input.to && Number.isFinite(t.r),
  );
  const strict = eligible(input.strict.trades);
  const frequency = eligible(input.frequency.trades);
  const frequencyIds = new Set(frequency.map(t => `${t.signalTs}:${t.direction}`));
  const eligibleResolvedTrades = strict.filter(t => frequencyIds.has(`${t.signalTs}:${t.direction}`)).length;
  return {
    status: eligibleResolvedTrades >= plan.minimumResolvedTrades ? "VALIDATED_SAMPLE" : "INSUFFICIENT_DATA",
    plan,
    from: input.from,
    to: input.to,
    strict: metrics(strict),
    frequency: metrics(frequency),
    eligibleResolvedTrades,
    excludedBeforeRegistration: all.filter(t => !Number.isFinite(t.signalTs) || t.signalTs! < plan.registeredAt).length,
    excludedUnresolvedOrAfterWindow: all.filter(t => !Number.isFinite(t.resolvedTs) || !Number.isFinite(t.signalTs) || t.resolvedTs! <= t.signalTs! || t.resolvedTs! > input.to || t.signalTs! > input.to).length,
    caveat: "This report validates only the preregistered future window. A sufficient sample is not proof of statistical significance or guaranteed future profitability; do not tune the frozen strategy using these outcomes.",
  };
}
