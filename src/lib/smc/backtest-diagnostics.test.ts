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
  it("does not count a TP1 touch as a win when net R is negative", () => {
    const trades = [trade({ r: -0.05, outcome: "WIN" }), trade({ ts: 2, r: 0.5, outcome: "LOSS" })];
    const result = statsFromTrades(trades, { filteredSetups: 0, noFillSetups: 0 });
    expect(result.winRate).toBe(50);
    expect(result.winningTrades).toBe(1);
    expect(result.losingTrades).toBe(1);
  });

  it("segments outcomes by LTF model and exit reason using net R", () => {
    const trades = [
      trade({ ltfModel: "SCOB", r: -1, outcome: "LOSS", exitReason: "SL" }),
      trade({ ts: 2, ltfModel: "CHOCH_FVG", r: 0.4, outcome: "WIN", exitReason: "TP2" }),
    ];
    const diagnostics = diagnoseBacktestTrades(trades);
    expect(diagnostics.byLtfModel[0].key).toBe("CHOCH_FVG");
    expect(diagnostics.byExitReason.find((item) => item.key === "SL")?.losses).toBe(1);
    expect(diagnostics.negativeNetTrades).toHaveLength(1);
  });
});
