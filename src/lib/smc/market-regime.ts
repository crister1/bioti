import type { BiasDirection, Candle } from "./types";

export type MarketRegimeKind = "TRENDING" | "RANGING" | "TRANSITIONAL" | "UNKNOWN";
export type MarketVolatilityState = "EXPANDING" | "NORMAL" | "CONTRACTING" | "UNKNOWN";

export interface MarketRegimeClassification {
  regime: MarketRegimeKind;
  direction: "LONG" | "SHORT" | null;
  volatility: MarketVolatilityState;
  confidence: "HIGH" | "MEDIUM" | "LOW";
  efficiencyRatio: number | null;
  volatilityRatio: number | null;
  htfBias: BiasDirection;
  mtfBias: BiasDirection;
  htfSamples: number;
  mtfSamples: number;
  reason: string;
}

function validCandles(candles: Candle[]): boolean {
  return candles.every((c) =>
    Number.isFinite(c.ts) && Number.isFinite(c.open) && Number.isFinite(c.high) &&
    Number.isFinite(c.low) && Number.isFinite(c.close) && c.close > 0 &&
    c.high >= c.low && c.high >= Math.max(c.open, c.close) &&
    c.low <= Math.min(c.open, c.close),
  );
}

/** Kaufman-style close-to-close efficiency over the most recent 20 completed HTF bars. */
export function calculateEfficiencyRatio(candles: Candle[], period = 20): number | null {
  if (candles.length < period + 1 || !validCandles(candles)) return null;
  const window = candles.slice(-(period + 1));
  const net = Math.abs(window[window.length - 1].close - window[0].close);
  let path = 0;
  for (let i = 1; i < window.length; i++) path += Math.abs(window[i].close - window[i - 1].close);
  if (!(path > 0) || !Number.isFinite(path)) return 0;
  return Math.max(0, Math.min(1, net / path));
}

function averageTrueRange(candles: Candle[], period: number): number | null {
  if (candles.length < period + 1 || !validCandles(candles)) return null;
  const tr: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const current = candles[i], previous = candles[i - 1];
    tr.push(Math.max(
      current.high - current.low,
      Math.abs(current.high - previous.close),
      Math.abs(current.low - previous.close),
    ));
  }
  const values = tr.slice(-period);
  const value = values.reduce((sum, item) => sum + item, 0) / values.length;
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Classifies the backdrop for display and historical segmentation only.
 * It does not change directional bias, countertrend eligibility, or trade gates.
 * Inputs must be completed provider candles already cut off at the evaluation time.
 */
export function classifyMarketRegime(input: {
  htfCandles: Candle[];
  mtfCandles: Candle[];
  htfBias: BiasDirection;
  mtfBias: BiasDirection;
}): MarketRegimeClassification {
  const { htfCandles, mtfCandles, htfBias, mtfBias } = input;
  const base = {
    direction: null as "LONG" | "SHORT" | null,
    htfBias,
    mtfBias,
    htfSamples: htfCandles.length,
    mtfSamples: mtfCandles.length,
  };
  if (htfCandles.length < 51 || mtfCandles.length < 30 || !validCandles(htfCandles) || !validCandles(mtfCandles)) {
    return {
      ...base,
      regime: "UNKNOWN",
      volatility: "UNKNOWN",
      confidence: "LOW",
      efficiencyRatio: null,
      volatilityRatio: null,
      reason: "Insufficient or invalid completed HTF/MTF candle history for regime classification.",
    };
  }

  const efficiencyRatio = calculateEfficiencyRatio(htfCandles, 20);
  const shortAtr = averageTrueRange(htfCandles, 14);
  const baselineAtr = averageTrueRange(htfCandles, 20);
  const volatilityRatio = shortAtr != null && baselineAtr != null ? shortAtr / baselineAtr : null;
  if (efficiencyRatio == null || volatilityRatio == null || !Number.isFinite(volatilityRatio)) {
    return {
      ...base,
      regime: "UNKNOWN",
      volatility: "UNKNOWN",
      confidence: "LOW",
      efficiencyRatio,
      volatilityRatio: null,
      reason: "Unable to calculate stable efficiency and volatility measurements.",
    };
  }

  const aligned = htfBias !== "RANGING" && htfBias === mtfBias;
  const bothRanging = htfBias === "RANGING" && mtfBias === "RANGING";
  let regime: MarketRegimeKind;
  let direction: "LONG" | "SHORT" | null = null;
  let confidence: MarketRegimeClassification["confidence"];
  let reason: string;

  if (aligned && efficiencyRatio >= 0.30) {
    regime = "TRENDING";
    direction = htfBias;
    confidence = efficiencyRatio >= 0.45 ? "HIGH" : "MEDIUM";
    reason = `HTF and MTF structure agree ${direction.toLowerCase()} with ${(efficiencyRatio * 100).toFixed(0)}% directional efficiency.`;
  } else if (bothRanging && efficiencyRatio <= 0.25) {
    regime = "RANGING";
    confidence = efficiencyRatio <= 0.15 ? "HIGH" : "MEDIUM";
    reason = `Both HTF and MTF structure are ranging; directional efficiency is only ${(efficiencyRatio * 100).toFixed(0)}%.`;
  } else {
    regime = "TRANSITIONAL";
    confidence = "MEDIUM";
    reason = aligned
      ? `HTF/MTF structure agrees, but directional efficiency (${(efficiencyRatio * 100).toFixed(0)}%) is too weak to confirm a trend.`
      : `HTF/MTF structure is mixed (HTF ${htfBias}, MTF ${mtfBias}); trend or range conditions are not confirmed.`;
  }

  const volatility: MarketRegimeClassification["volatility"] =
    volatilityRatio >= 1.35 ? "EXPANDING" :
    volatilityRatio <= 0.75 ? "CONTRACTING" : "NORMAL";

  return {
    ...base,
    regime,
    direction,
    volatility,
    confidence,
    efficiencyRatio,
    volatilityRatio,
    reason,
  };
}
