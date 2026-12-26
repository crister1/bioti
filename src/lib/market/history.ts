/** Provider-native history window shared by chart, analysis, scanner and backtester. */
export const HISTORY_DAYS = 30;
const TF_MINUTES: Record<string, number> = { M1: 1, M5: 5, M15: 15, M30: 30, "1H": 60, "4H": 240, "1D": 1440 };
/** 30 days of native bars plus two boundary bars for closed-candle filtering. */
export function historyLimit(timeframe: string): number {
  const minutes = TF_MINUTES[timeframe];
  if (!minutes) throw new Error(`Unsupported timeframe: ${timeframe}`);
  return Math.min(50_000, Math.ceil((HISTORY_DAYS * 24 * 60) / minutes) + 2);
}
