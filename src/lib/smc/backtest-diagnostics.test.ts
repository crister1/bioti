import { describe, expect, it } from "vitest";
import type { BacktestTrade } from "./backtest";
import { diagnoseBacktestTrades } from "./backtest-diagnostics";
import { statsFromTrades } from "./backtest-cache";

const trade = (overrides: Partial<BacktestTrade>): BacktestTrade => ({
  ts: 1,
  direction: "LONG",
  entry: 100,
  sl: 98,
  tp1: 102,
  tp: 104,
  exit: 100,
  outcome: "WIN",
  exitReason: "TP1",
  tp1Touched: true,
  hitTP1: true,
  timedOut: false,
  unfilledRunner: false,
  r: -0.05,
  ...overrides,
});

describe("net backtest accounting", () => {
  it("counts a TP1 touch as a win even when friction makes net R negative", () => {
    const trades = [
      trade({ r: -0.05, outcome: "LOSS", exitReason: "BE_AFTER_TP1", tp1Touched: true }),
      trade({ ts: 2, r: -1, outcome: "LOSS", exitReason: "SL", tp1Touched: false }),
    ];
    const result = statsFromTrades(trades, { filteredSetups: 0, noFillSetups: 0 });
    expect(result.winRate).toBe(50);
    expect(result.winningTrades).toBe(1);
    expect(result.losingTrades).toBe(1);
    expect(result.tp1Touches).toBe(1);
    expect(result.profitFactor).toBe(0);
  });

  it("classifies TP1 touches as wins in grouped diagnostics while retaining net-R economics", () => {
    const trades = [
      trade({ ltfModel: "SCOB", r: -0.05, outcome: "LOSS", exitReason: "BE_AFTER_TP1", tp1Touched: true }),
      trade({ ts: 2, ltfModel: "SCOB", r: -1, outcome: "LOSS", exitReason: "SL", tp1Touched: false }),
      trade({ ts: 3, ltfModel: "CHOCH_FVG", r: 0.4, outcome: "WIN", exitReason: "TP2" }),
    ];
    const diagnostics = diagnoseBacktestTrades(trades);
    const scob = diagnostics.byLtfModel.find((item) => item.key === "SCOB");
    expect(diagnostics.byLtfModel[0].key).toBe("CHOCH_FVG");
    expect(scob?.wins).toBe(1);
    expect(scob?.losses).toBe(1);
    expect(scob?.netR).toBeCloseTo(-1.05);
    expect(scob?.profitFactor).toBe(0);
    expect(diagnostics.byExitReason.find((item) => item.key === "SL")?.losses).toBe(1);
    expect(diagnostics.negativeNetTrades).toHaveLength(2);
  });

  it("segments net outcomes by the regime captured at signal time", () => {
    const trending = { regime: "TRENDING" as const, direction: "LONG" as const, volatility: "NORMAL" as const, confidence: "HIGH" as const, efficiencyRatio: 0.7, volatilityRatio: 1, htfBias: "LONG" as const, mtfBias: "LONG" as const, htfSamples: 80, mtfSamples: 80, reason: "Aligned" };
    const ranging = { ...trending, regime: "RANGING" as const, direction: null, htfBias: "RANGING" as const, mtfBias: "RANGING" as const };
    const diagnostics = diagnoseBacktestTrades([
      trade({ marketRegime: trending, r: 0.8, outcome: "WIN" }),
      trade({ ts: 2, marketRegime: ranging, r: -1, outcome: "LOSS", tp1Touched: false }),
      trade({ ts: 3, marketRegime: undefined, r: 0.2, outcome: "WIN" }),
    ]);
    expect(diagnostics.byMarketRegime.find((item) => item.key === "TRENDING")?.avgR).toBeCloseTo(0.8);
    expect(diagnostics.byMarketRegime.find((item) => item.key === "RANGING")?.losses).toBe(1);
    expect(diagnostics.byMarketRegime.find((item) => item.key === "UNKNOWN")?.trades).toBe(1);
  });
});
