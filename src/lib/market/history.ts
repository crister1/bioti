/** Provider-native history window shared by chart, analysis, scanner and backtester. */
export const HISTORY_DAYS = 30;
/** Bounded native history for live screening; backtests continue using the full history window. */
export const SCAN_HISTORY_MAX_BARS = 1_000;
const TF_MINUTES: Record<string, number> = { M1: 1, M5: 5, M15: 15, M30: 30, "1H": 60, "4H": 240, "1D": 1440 };
/** 30 days of native bars plus two boundary bars for closed-candle filtering. */
export function historyLimit(timeframe: string): number {
  const minutes = TF_MINUTES[timeframe];
  if (!minutes) throw new Error(`Unsupported timeframe: ${timeframe}`);
  return Math.min(50_000, Math.ceil((HISTORY_DAYS * 24 * 60) / minutes) + 2);
}

/** Recent native bars for live scanner screening only. */
export function scanHistoryLimit(timeframe: string): number {
  return Math.min(historyLimit(timeframe), SCAN_HISTORY_MAX_BARS);
}
