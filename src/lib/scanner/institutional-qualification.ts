/**
 * Institutional scanner qualification.
 *
 * A setup is promoted only when its own same-matrix/mode backtest has enough
 * completed trades, positive net expectancy, profit factor above 1, and a
 * 95% Wilson lower confidence bound of at least 90% for net-positive outcomes.
 *
 * Thirty-five consecutive net-positive trades is the smallest sample that can
 * satisfy the 90% lower-bound requirement. This is a validation gate, not a
 * promise of future performance or a claim that the strategy itself is 90%.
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

export function qualifiesForInstitutionalScan(input: {
  totalTrades: number;
  winningTrades?: number;
  winRate: number;
  profitFactor: number;
  avgR: number;
}): boolean {
  const { totalTrades, winRate, profitFactor, avgR } = input;
  if (!Number.isInteger(totalTrades) || totalTrades < INSTITUTIONAL_MIN_VALIDATION_TRADES) return false;
  if (!Number.isFinite(winRate) || winRate < INSTITUTIONAL_TARGET_WIN_RATE) return false;
  if (!(profitFactor > 1) || Number.isNaN(profitFactor)) return false;
  if (!Number.isFinite(avgR) || avgR <= 0) return false;

  const wins = input.winningTrades ?? Math.round((winRate / 100) * totalTrades);
  if (!Number.isInteger(wins) || wins < 0 || wins > totalTrades) return false;
  return wilsonWinRateLowerBound(wins, totalTrades) >= INSTITUTIONAL_MIN_WIN_RATE_LOWER_BOUND;
}
