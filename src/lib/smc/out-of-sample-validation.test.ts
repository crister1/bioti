import { describe, expect, it } from "vitest";
import type { BacktestResult, BacktestTrade } from "./backtest";
import { buildOutOfSampleReport, createOutOfSamplePlan } from "./out-of-sample-validation";

const trade = (signalTs: number, resolvedTs: number, r: number): BacktestTrade => ({
  ts: signalTs, signalTs, resolvedTs, direction: "LONG", entry: 1, sl: 0.5, tp1: 2, tp: 3, exit: r > 0 ? 2 : 0.5,
  outcome: r > 0 ? "WIN" : "LOSS", exitReason: r > 0 ? "TP1" : "SL", tp1Touched: r > 0, hitTP1: r > 0,
  timedOut: false, unfilledRunner: false, r,
});
const result = (trades: BacktestTrade[]): BacktestResult => ({
  trades, winRate: 50, profitFactor: 1, totalTrades: trades.length, avgR: 0.1, equityCurve: [],
  signalsScored: trades.length, qualifiedSignals: trades.length, filteredSetups: 0, noFillSetups: 0,
  slHits: 0, tp1Hits: 0, tp1Touches: 0, tp2Hits: 0, timedOutTrades: 0, unfilledRunners: 0,
});

describe("untouched out-of-sample validation", () => {
  it("freezes a plan and enforces a minimum sample of at least 30", () => {
    expect(() => createOutOfSamplePlan({ registeredAt: 100, symbol: "BTC/USDT", matrix: "C", provider: "mexc", minimumResolvedTrades: 10 })).toThrow(/at least 30/);
    expect(createOutOfSamplePlan({ registeredAt: 100, symbol: "BTC/USDT", matrix: "C", provider: "mexc" }).minimumResolvedTrades).toBe(30);
  });
  it("rejects a window that predates registration or changes provider", () => {
    const plan = createOutOfSamplePlan({ registeredAt: 100, symbol: "BTC/USDT", matrix: "C", provider: "mexc" });
    const empty = result([]);
    expect(() => buildOutOfSampleReport({ plan, provider: "mexc", from: 99, to: 200, strict: empty, frequency: empty })).toThrow(/at or after/);
    expect(() => buildOutOfSampleReport({ plan, provider: "oanda", from: 100, to: 200, strict: empty, frequency: empty })).toThrow(/provider differs/);
  });
  it("excludes pre-registration, unresolved and post-window outcomes", () => {
    const plan = createOutOfSamplePlan({ registeredAt: 100, symbol: "BTC/USDT", matrix: "C", provider: "mexc" });
    const trades = [trade(90, 110, 1), trade(110, 120, 1), trade(130, 250, -1), trade(140, 160, -1)];
    const report = buildOutOfSampleReport({ plan, provider: "mexc", from: 100, to: 200, strict: result(trades), frequency: result(trades) });
    expect(report.strict.trades).toBe(2);
    expect(report.excludedBeforeRegistration).toBe(2);
    expect(report.excludedUnresolvedOrAfterWindow).toBe(2);
    expect(report.status).toBe("INSUFFICIENT_DATA");
  });

  it("requires matching signal identities across both modes for paired sample size", () => {
    const plan = createOutOfSamplePlan({ registeredAt: 100, symbol: "BTC/USDT", matrix: "C", provider: "mexc" });
    const strict = Array.from({ length: 30 }, (_, i) => trade(110 + i * 2, 111 + i * 2, 1));
    const frequency = Array.from({ length: 30 }, (_, i) => trade(111 + i * 2, 112 + i * 2, 1));
    const report = buildOutOfSampleReport({ plan, provider: "mexc", from: 100, to: 300, strict: result(strict), frequency: result(frequency) });
    expect(report.strict.trades).toBe(30);
    expect(report.frequency.trades).toBe(30);
    expect(report.eligibleResolvedTrades).toBe(0);
    expect(report.status).toBe("INSUFFICIENT_DATA");
  });
  it("reports a validated sample only after 30 paired resolved outcomes", () => {
    const plan = createOutOfSamplePlan({ registeredAt: 100, symbol: "BTC/USDT", matrix: "C", provider: "mexc" });
    const trades = Array.from({ length: 30 }, (_, i) => trade(110 + i * 2, 111 + i * 2, i % 2 ? -1 : 1));
    const report = buildOutOfSampleReport({ plan, provider: "mexc", from: 100, to: 300, strict: result(trades), frequency: result(trades) });
    expect(report.status).toBe("VALIDATED_SAMPLE");
    expect(report.eligibleResolvedTrades).toBe(30);
  });
});
