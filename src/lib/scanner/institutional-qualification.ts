/**
 * Institutional scanner qualification.
 *
 * A setup is promoted only when its same-symbol/matrix/mode backtest has enough
 * fully resolved trades, positive net expectancy, profit factor above 1, and a
 * 95% Wilson lower confidence bound of at least 90% for net-positive outcomes.
 *
 * Thirty-five consecutive net-positive trades is the smallest sample that can
 * satisfy the 90% lower-bound requirement. Open TP1 runners are excluded.
 * This is a validation gate, not a promise of future performance.
 */
export const INSTITUTIONAL_MIN_VALIDATION_TRADES = 35;
export const INSTITUTIONAL_TARGET_WIN_RATE = 90;
export const INSTITUTIONAL_MIN_WIN_RATE_LOWER_BOUND = 0.9;

const Z_95 = 1.959963984540054;

export function wilsonWinRateLowerBound(wins: number, trades: number): number {
  if (!Number.isInteger(wins) || !Number.isInteger(trades) || trades <= 0 || wins < 0 || wins > trades) {
    return 0;
  }
  const p = wins / trades;
  const z2 = Z_95 * Z_95;
  const denominator = 1 + z2 / trades;
  const center = (p + z2 / (2 * trades)) / denominator;
  const margin = (Z_95 * Math.sqrt((p * (1 - p) + z2 / (4 * trades)) / trades)) / denominator;
  return Math.max(0, center - margin);
}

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

  if (winRate < INSTITUTIONAL_TARGET_WIN_RATE || !(profitFactor > 1) || !Number.isFinite(avgR) || avgR <= 0) {
    return false;
  }
  return wilsonWinRateLowerBound(wins, totalTrades) >= INSTITUTIONAL_MIN_WIN_RATE_LOWER_BOUND;
}
