import { describe, expect, it } from "vitest";
import type { BacktestTrade } from "./backtest";
import {
  buildEmpiricalCalibrationReport,
  estimateEmpiricalWinProbability,
  scoreBand,
} from "./empirical-calibration";

function trade(input: Partial<BacktestTrade> & Pick<BacktestTrade, "signalTs" | "resolvedTs">): BacktestTrade {
  return {
    ts: input.signalTs!,
    direction: "LONG",
    entry: 100,
    sl: 99,
    tp1: 101,
    tp: 102,
    exit: 101,
    outcome: "WIN",
    exitReason: "TP1",
    tp1Touched: true,
    hitTP1: true,
    timedOut: false,
    unfilledRunner: false,
    r: 1,
    confluence: 75,
    marketRegime: { regime: "TRENDING", direction: "LONG", volatility: "NORMAL", confidence: "HIGH", efficiencyRatio: 0.6, volatilityRatio: 1, htfBias: "LONG", mtfBias: "LONG", htfSamples: 60, mtfSamples: 60, reason: "test" },
    ...input,
  };
}

describe("empirical win probability calibration", () => {
  it("uses fixed confluence bands and does not turn grades into probabilities", () => {
    expect(scoreBand(75)).toBe("70-79");
    expect(scoreBand(85)).toBe("80-89");
    expect(scoreBand(95)).toBe("90+");
    expect(scoreBand(60)).toBe("BELOW_70");
  });

  it("does not publish a percentage below the minimum sample size", () => {
    const history = Array.from({ length: 29 }, (_, i) =>
      trade({ signalTs: i + 1, resolvedTs: i + 100, r: i % 2 ? 1 : -1 }),
    );
    const estimate = estimateEmpiricalWinProbability(history, { confluence: 75, regime: "TRENDING" }, 1000);
    expect(estimate.probability).toBeNull();
    expect(estimate.sampleSize).toBe(29);
    expect(estimate.source).toBe("INSUFFICIENT");
  });

  it("uses only outcomes fully resolved before the requested as-of time", () => {
    const history = Array.from({ length: 35 }, (_, i) =>
      trade({ signalTs: i + 1, resolvedTs: i < 30 ? i + 100 : 2000 + i, r: 1 }),
    );
    const estimate = estimateEmpiricalWinProbability(history, { confluence: 75, regime: "TRENDING" }, 1000);
    expect(estimate.probability).not.toBeNull();
    expect(estimate.sampleSize).toBe(30);
    expect(estimate.wins).toBe(30);
    expect(estimate.lowerBound).toBeLessThan(1);
    expect(estimate.upperBound).toBeLessThanOrEqual(1);
  });

  it("falls back from a sparse score-and-regime cohort to a sufficiently sized score band", () => {
    const history = Array.from({ length: 30 }, (_, i) =>
      trade({
        signalTs: i + 1,
        resolvedTs: i + 100,
        marketRegime: { regime: i < 15 ? "TRENDING" : "RANGING", direction: null, volatility: "NORMAL", confidence: "LOW", efficiencyRatio: 0.2, volatilityRatio: 1, htfBias: "RANGING", mtfBias: "RANGING", htfSamples: 60, mtfSamples: 60, reason: "test" },
        r: i < 18 ? 1 : -1,
      }),
    );
    const estimate = estimateEmpiricalWinProbability(history, { confluence: 75, regime: "TRENDING" }, 1000);
    expect(estimate.source).toBe("SCORE_BAND");
    expect(estimate.sampleSize).toBe(30);
    expect(estimate.probability).toBeCloseTo(19 / 32);
  });

  it("walks forward using only trades resolved before each signal and scores predictions", () => {
    const prior = Array.from({ length: 30 }, (_, i) =>
      trade({ signalTs: i + 1, resolvedTs: i + 100, r: i < 20 ? 1 : -1 }),
    );
    const firstTarget = trade({ signalTs: 1000, resolvedTs: 2000, r: 1 });
    const secondTarget = trade({ signalTs: 2100, resolvedTs: 3000, r: -1 });
    const report = buildEmpiricalCalibrationReport([...prior, firstTarget, secondTarget]);
    expect(report.method).toBe("EXPANDING_WALK_FORWARD");
    expect(report.eligibleTrades).toBe(32);
    expect(report.scoredPredictions).toBe(2);
    expect(report.insufficientPredictions).toBe(30);
    expect(report.brierScore).not.toBeNull();
    expect(report.logLoss).not.toBeNull();
    expect(report.reliability.reduce((sum, bin) => sum + bin.predictions, 0)).toBe(2);
  });

  it("does not use a later-resolving outcome to predict an earlier signal", () => {
    const history = Array.from({ length: 40 }, (_, i) =>
      trade({ signalTs: i + 1, resolvedTs: 5000 + i, r: 1 }),
    );
    const report = buildEmpiricalCalibrationReport([
      ...history,
      trade({ signalTs: 1000, resolvedTs: 6000, r: -1 }),
    ]);
    expect(report.scoredPredictions).toBe(0);
    expect(report.insufficientPredictions).toBe(41);
  });

  it("excludes legacy trades whose signal and resolution chronology is missing", () => {
    const legacy = trade({ signalTs: 1, resolvedTs: 100 });
    delete (legacy as Partial<BacktestTrade>).signalTs;
    delete (legacy as Partial<BacktestTrade>).resolvedTs;
    const report = buildEmpiricalCalibrationReport([legacy]);
    expect(report.eligibleTrades).toBe(0);
    expect(report.excludedTradesWithoutChronology).toBe(1);
  });
});
