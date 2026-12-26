import type { Candle, ConfluenceModule, Direction } from "./types";

// Core SMC is an independent 35/35 qualification gate.
// Supplemental modules contribute to the displayed aggregate score only; they can never
// compensate for a failed Core SMC checklist.
export const CONFLUENCE_THRESHOLD = 35;

export function scoreConfluence(params: { coreSMCValid: boolean; sdVolumeBacked: boolean; crtVelocity: boolean; breakoutRetest: boolean; horizontalSR: boolean; }): { modules: ConfluenceModule[]; total: number; triggered: boolean; threshold: number } {
  const modules: ConfluenceModule[] = [
    { key: "CORE_SMC", label: "Core SMC Engine (Anchor)", max: 35, passed: params.coreSMCValid, points: params.coreSMCValid ? 35 : 0, detail: params.coreSMCValid ? "Core SMC qualification passed · 35/35" : "Core SMC qualification failed · below 35/35" },
    { key: "SUPPLY_DEMAND", label: "Volume-Backed S&D Wick Zone", max: 20, passed: params.sdVolumeBacked, points: params.sdVolumeBacked ? 20 : 0, detail: params.sdVolumeBacked ? "Zone aligns with HVN / positive delta" : "Not aligned with HVN" },
    { key: "CRT", label: "CRT Volatility Recovery", max: 15, passed: params.crtVelocity, points: params.crtVelocity ? 15 : 0, detail: params.crtVelocity ? "Recovery candle ≥1.5× 20MA volume" : "No velocity recovery" },
    { key: "BREAKOUT_RETEST", label: "Structural Breakout & Retest", max: 15, passed: params.breakoutRetest, points: params.breakoutRetest ? 15 : 0, detail: params.breakoutRetest ? "CHoCH flip line retested" : "No confirmed retest" },
    { key: "HORIZONTAL_SR", label: "Macro Horizontal S&R", max: 15, passed: params.horizontalSR, points: params.horizontalSR ? 15 : 0, detail: params.horizontalSR ? "≥2 touches within ±0.20·ATR" : "No macro boundary confluence" },
  ];
  const total = modules.reduce((a, m) => a + m.points, 0);
  return { modules, total, triggered: params.coreSMCValid, threshold: CONFLUENCE_THRESHOLD };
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
