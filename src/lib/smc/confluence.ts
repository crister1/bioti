import type { Candle, ConfluenceModule, Direction } from "./types";

export const CONFLUENCE_THRESHOLD = 70;
/** Legacy diagnostic constant; Core SMC alone is no longer an execution qualification. */
export const CORE_SMC_THRESHOLD = 35;

export function scoreConfluence(params: { coreSMCValid: boolean; sdVolumeBacked: boolean; crtVelocity: boolean; breakoutRetest: boolean; horizontalSR: boolean; }): { modules: ConfluenceModule[]; total: number; triggered: boolean; threshold: number } {
  const modules: ConfluenceModule[] = [
    { key: "CORE_SMC", label: "Core SMC Engine (Anchor)", max: 35, passed: params.coreSMCValid, points: params.coreSMCValid ? 35 : 0, detail: params.coreSMCValid ? "6/6 rules passing" : "6-rule verification failed" },
    { key: "SUPPLY_DEMAND", label: "Volume-Backed S&D Wick Zone", max: 20, passed: params.sdVolumeBacked, points: params.sdVolumeBacked ? 20 : 0, detail: params.sdVolumeBacked ? "Zone aligns with HVN / positive delta" : "Not aligned with HVN" },
    { key: "CRT", label: "CRT Volatility Recovery", max: 15, passed: params.crtVelocity, points: params.crtVelocity ? 15 : 0, detail: params.crtVelocity ? "Recovery candle ≥1.5× 20MA volume" : "No velocity recovery" },
    { key: "BREAKOUT_RETEST", label: "Structural Breakout & Retest", max: 15, passed: params.breakoutRetest, points: params.breakoutRetest ? 15 : 0, detail: params.breakoutRetest ? "CHoCH flip line retested" : "No confirmed retest" },
    { key: "HORIZONTAL_SR", label: "Macro Horizontal S&R", max: 15, passed: params.horizontalSR, points: params.horizontalSR ? 15 : 0, detail: params.horizontalSR ? "≥2 touches within ±0.25·ATR or validated protected level" : "No macro boundary confluence" },
  ];
  const total = modules.reduce((a, m) => a + m.points, 0);
  const corroborators = modules.filter((module) => module.key !== "CORE_SMC" && module.passed);
  // Require independent corroboration beyond the six-rule Core SMC anchor.
  // At least one corroborator must be price/structure based; volume-only evidence
  // (S&D + CRT) cannot qualify a trade by itself.
  const hasStructuralCorroboration = params.breakoutRetest || params.horizontalSR;
  const triggered = params.coreSMCValid &&
    total >= CONFLUENCE_THRESHOLD &&
    corroborators.length >= 2 &&
    hasStructuralCorroboration;
  return { modules, total, triggered, threshold: CONFLUENCE_THRESHOLD };
}

export function detectCRT(candles: Candle[], direction: Direction): boolean {
  if (candles.length < 22) return false;
  const recent = candles.slice(-3);
  const volMA = candles.slice(-23, -3).reduce((a, c) => a + c.volume, 0) / 20;
  const recovery = recent[2];
  const bodyRecover = direction === "LONG"
    ? recovery.close > recovery.open && recovery.close > recent[1].open
    : recovery.close < recovery.open && recovery.close < recent[1].open;
  return bodyRecover && recovery.volume >= volMA * 1.5;
}

/** Find a volume-backed reversal close within five bars after the latest POI tap. */
export function hasPostTapCRTRecovery(
  candles: Candle[],
  direction: Direction,
  tapIndex: number,
  windowSize = 8,
): boolean {
  if (candles.length < 22 || tapIndex < 0 || tapIndex >= candles.length) return false;
  const start = Math.max(tapIndex + 1, 2);
  const end = Math.min(candles.length, tapIndex + 1 + windowSize);
  for (let i = start; i < end; i++) {
    if (i < 20) continue;
    const previous = candles[i - 1];
    const previousPrevious = candles[i - 2];
    const recovery = candles[i];
    const bodyRecover = direction === "LONG"
      ? recovery.close > recovery.open && recovery.close > previous.open && previous.close <= previousPrevious.close
      : recovery.close < recovery.open && recovery.close < previous.open && previous.close >= previousPrevious.close;
    if (!bodyRecover) continue;
    const volMA = candles.slice(i - 20, i).reduce((a, c) => a + c.volume, 0) / 20;
    if (recovery.volume >= volMA * 1.5) return true;
  }
  return false;
}

/** S&R qualifies from two historical touches or a nearby validated protected boundary. */
export function hasHorizontalSR(
  candles: Candle[],
  levels: number[],
  protectedLevel: number | undefined,
  tolerance: number,
): boolean {
  if (!(tolerance >= 0) || !Number.isFinite(tolerance)) return false;
  const validLevels = levels.filter((level) => Number.isFinite(level));
  if (protectedLevel != null && Number.isFinite(protectedLevel) &&
      validLevels.some((level) => Math.abs(level - protectedLevel) <= tolerance)) return true;
  return validLevels.some((level) => {
    let touches = 0;
    for (const candle of candles) {
      if (candle.high >= level - tolerance && candle.low <= level + tolerance) touches++;
      if (touches >= 2) return true;
    }
    return false;
  });
}
