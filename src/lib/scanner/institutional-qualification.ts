/**
 * Institutional scanner qualification.
 *
 * A setup is promoted only when its same-symbol/matrix/mode backtest has a
 * minimum resolved sample, at least the strategy's 70% win-rate requirement,
 * positive net expectancy, and profit factor above 1. Open TP1 runners are
 * excluded from the resolved sample.
 *
 * This is a validation gate, not a promise of future performance.
 */
export const INSTITUTIONAL_MIN_VALIDATION_TRADES = 35;
export const INSTITUTIONAL_TARGET_WIN_RATE = 70;

export function qualifiesForInstitutionalScan(trades: Array<{
  r: number;
  runnerOpen?: boolean;
  signalTs?: number;
  resolvedTs?: number;
}>): boolean {
  // A partially banked TP1 with an unresolved runner is not a completed trade.
  const resolved = trades.filter((trade) => !trade.runnerOpen);
  const totalTrades = resolved.length;
  if (totalTrades < INSTITUTIONAL_MIN_VALIDATION_TRADES) return false;
  if (resolved.some((trade) =>
    !Number.isFinite(trade.r) ||
    !Number.isFinite(trade.signalTs) ||
    !Number.isFinite(trade.resolvedTs) ||
    trade.resolvedTs! <= trade.signalTs!
  )) return false;

  const wins = resolved.filter((trade) => trade.r > 0).length;
  const winRate = (wins / totalTrades) * 100;
  const netR = resolved.reduce((sum, trade) => sum + trade.r, 0);
  const grossWin = resolved.reduce((sum, trade) => sum + Math.max(0, trade.r), 0);
  const grossLoss = Math.abs(resolved.reduce((sum, trade) => sum + Math.min(0, trade.r), 0));
  const profitFactor = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0;
  const avgR = netR / totalTrades;

  return winRate >= INSTITUTIONAL_TARGET_WIN_RATE &&
    profitFactor > 1 &&
    Number.isFinite(avgR) &&
    avgR > 0;
}
